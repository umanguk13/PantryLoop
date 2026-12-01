"""Real orchestrator + repository + idempotency store on PostgreSQL as ai_rt (task 10.3).

Covers AC-001, AC-003, AC-004 to AC-010: manual fallback, uncertainty, no claims, quota,
idempotent replay, image-reference rejection and organization from the caller.
"""

from __future__ import annotations

import uuid
from typing import Any

import psycopg
import pytest

from app.core.config import QuotaPolicy, Settings
from app.core.errors import AppError
from app.infrastructure.analysis_repository import AnalysisRepository
from app.infrastructure.db import Database
from app.infrastructure.idempotency import IdempotencyStore
from app.providers.chain import BackoffPolicy
from app.schemas.suggestion import (
    DescriptionRequest,
    DescriptionSuggestion,
    ImageAnalysisRequest,
    ListingSuggestion,
    NameCategoryRequest,
    StructuredListingSuggestion,
    SuggestedItem,
    SuggestionRequest,
)
from app.services.analysis_orchestrator import AnalysisOrchestrator, contains_claim
from app.services.image_reference import InMemoryImageReferenceValidator
from app.services.quota import InMemoryQuotaGate
from tests.test_analysis_orchestrator import (
    OPS,
    Caller,
    DownProvider,
    ScriptedProvider,
    _nosleep,
    _policy,
    _use_provider,
)

pytestmark = pytest.mark.integration


def _build(
    database: Database, limit: int = 5
) -> tuple[AnalysisOrchestrator, InMemoryImageReferenceValidator, AnalysisRepository]:
    policy = _policy(quota_policies={op: QuotaPolicy(limit=limit, window_seconds=60) for op in OPS})
    settings = Settings(policy=policy)
    repository = AnalysisRepository(database)
    images = InMemoryImageReferenceValidator()
    orchestrator = AnalysisOrchestrator(
        settings=settings,
        quota=InMemoryQuotaGate(policy.quota_policies or {}),
        idempotency=IdempotencyStore(database, repository),
        image_references=images,
        backoff=BackoffPolicy(base_delay_ms=0, factor=1.0, max_delay_ms=0),
        sleep=_nosleep,
    )
    return orchestrator, images, repository


def _caller(org_ids: list[str]) -> Caller:
    org = str(uuid.uuid4())
    org_ids.append(org)
    return Caller(user_id=str(uuid.uuid4()), organization_id=org)


def _rows(conn: psycopg.Connection[tuple[object, ...]], org: str) -> list[tuple[Any, ...]]:
    return conn.execute(
        "SELECT operation, outcome, uncertainty, confidence, requested_by_user_id::text, "
        "suggestion_payload::text FROM ai.ai_analysis_record WHERE organization_id = %s "
        "ORDER BY created_at",
        (org,),
    ).fetchall()


async def test_stub_chain_persists_one_record_per_operation(
    database: Database, org_ids: list[str], mig_conn: psycopg.Connection[tuple[object, ...]]
) -> None:
    o, images, _ = _build(database)
    caller = _caller(org_ids)
    ref = images.issue("img-1", caller.organization_id)
    await o.analyze_food_image(
        caller, ImageAnalysisRequest(image_reference=ref), idempotency_key="a", correlation_id="c"
    )
    await o.suggest_name_category(
        caller, NameCategoryRequest(text="rice"), idempotency_key="b", correlation_id="c"
    )
    await o.generate_description(
        caller, DescriptionRequest(name="rice"), idempotency_key="c", correlation_id="c"
    )
    res = await o.suggest_listing(
        caller, SuggestionRequest(description="rice"), idempotency_key="d", correlation_id="c"
    )
    assert isinstance(res.response.result, StructuredListingSuggestion)
    rows = _rows(mig_conn, caller.organization_id)
    assert len(rows) == 4
    assert {r[2] for r in rows} == {"no_suggestion"}
    assert {r[4] for r in rows} == {caller.user_id}


async def test_manual_fallback_records_provider_unavailable_and_succeeds(
    database: Database,
    org_ids: list[str],
    mig_conn: psycopg.Connection[tuple[object, ...]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_provider(monkeypatch, DownProvider())
    o, _, repository = _build(database)
    caller = _caller(org_ids)
    res = await o.suggest_listing(
        caller, SuggestionRequest(description="rice"), idempotency_key="k", correlation_id="c"
    )
    assert res.provider_unavailable and res.error_code == "AI_PROVIDER_UNAVAILABLE"
    assert res.response.result.uncertainty == "provider_unavailable"
    ((operation, outcome, uncertainty, confidence, _, _),) = _rows(mig_conn, caller.organization_id)
    assert (operation, outcome, uncertainty) == (
        "STRUCTURED_LISTING_SUGGESTION",
        "provider_unavailable",
        "provider_unavailable",
    )
    assert float(confidence) == 0.0
    stored = await repository.get(caller.organization_id, res.response.analysis_id)
    assert stored is not None and stored.outcome == "provider_unavailable"


async def test_low_confidence_and_unknown_item_persist_as_uncertainty(
    database: Database,
    org_ids: list[str],
    mig_conn: psycopg.Connection[tuple[object, ...]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    low = ListingSuggestion(
        items=[SuggestedItem(name="Rice", confidence=0.2, uncertainty="none")],
        overall_confidence=0.2,
        uncertainty="none",
        provider="stub",
    )
    unknown = ListingSuggestion(
        items=[], overall_confidence=0.9, uncertainty="unknown_item", provider="stub"
    )
    desc = DescriptionSuggestion(description="", confidence=0.0, uncertainty="no_suggestion")
    o, _, _ = _build(database)
    caller = _caller(org_ids)
    _use_provider(monkeypatch, ScriptedProvider(low, desc))
    await o.suggest_name_category(
        caller, NameCategoryRequest(text="x"), idempotency_key="low", correlation_id="c"
    )
    _use_provider(monkeypatch, ScriptedProvider(unknown, desc))
    await o.suggest_name_category(
        caller, NameCategoryRequest(text="x"), idempotency_key="unk", correlation_id="c"
    )
    rows = _rows(mig_conn, caller.organization_id)
    assert sorted(r[2] for r in rows) == ["low_confidence", "unknown_item"]
    assert {r[1] for r in rows} == {"uncertain"}


async def test_stored_records_never_contain_claims(
    database: Database,
    org_ids: list[str],
    mig_conn: psycopg.Connection[tuple[object, ...]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = SuggestedItem(name="Fresh rice 5 kg", confidence=0.9, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.9, uncertainty="none", provider="stub"
    )
    desc = DescriptionSuggestion(
        description="Safe to eat, expires tomorrow, kept at 4 \u00b0C",
        confidence=0.9,
        uncertainty="none",
    )
    _use_provider(monkeypatch, ScriptedProvider(listing, desc))
    o, _, _ = _build(database)
    caller = _caller(org_ids)
    await o.suggest_listing(
        caller, SuggestionRequest(description="rice"), idempotency_key="a", correlation_id="c"
    )
    await o.generate_description(
        caller, DescriptionRequest(name="rice"), idempotency_key="b", correlation_id="c"
    )
    rows = _rows(mig_conn, caller.organization_id)
    assert len(rows) == 2
    for row in rows:
        assert not contains_claim(row[5])


async def test_replay_creates_one_record_and_no_second_quota_use(
    database: Database, org_ids: list[str], mig_conn: psycopg.Connection[tuple[object, ...]]
) -> None:
    o, _, _ = _build(database, limit=1)
    caller = _caller(org_ids)
    req = NameCategoryRequest(text="rice")
    first = await o.suggest_name_category(caller, req, idempotency_key="same", correlation_id="c1")
    second = await o.suggest_name_category(caller, req, idempotency_key="same", correlation_id="c2")
    assert not first.replayed and second.replayed
    assert second.response.analysis_id == first.response.analysis_id
    assert len(_rows(mig_conn, caller.organization_id)) == 1
    # Limit is 1 and only the first call used it, so a new key is rejected.
    with pytest.raises(AppError) as e:
        await o.suggest_name_category(caller, req, idempotency_key="other", correlation_id="c")
    assert e.value.code == "AI_QUOTA_EXCEEDED" and e.value.status_code == 429
    assert len(_rows(mig_conn, caller.organization_id)) == 1


async def test_quota_exhaustion_writes_no_record(
    database: Database, org_ids: list[str], mig_conn: psycopg.Connection[tuple[object, ...]]
) -> None:
    o, _, _ = _build(database, limit=2)
    caller = _caller(org_ids)
    req = NameCategoryRequest(text="rice")
    for key in ("a", "b"):
        await o.suggest_name_category(caller, req, idempotency_key=key, correlation_id="c")
    with pytest.raises(AppError) as e:
        await o.suggest_name_category(caller, req, idempotency_key="c", correlation_id="c")
    assert e.value.code == "AI_QUOTA_EXCEEDED"
    assert int(e.value.headers["Retry-After"]) >= 1
    assert len(_rows(mig_conn, caller.organization_id)) == 2


async def test_invalid_image_reference_rejected_before_fetch_and_record(
    database: Database, org_ids: list[str], mig_conn: psycopg.Connection[tuple[object, ...]]
) -> None:
    o, images, _ = _build(database)
    caller = _caller(org_ids)
    foreign = images.issue("img-x", str(uuid.uuid4()))
    for ref in ("garbage", foreign):
        with pytest.raises(AppError) as e:
            await o.analyze_food_image(
                caller,
                ImageAnalysisRequest(image_reference=ref),
                idempotency_key="k",
                correlation_id="c",
            )
        assert e.value.code == "IMAGE_REFERENCE_INVALID"
    assert _rows(mig_conn, caller.organization_id) == []


async def test_record_is_scoped_to_the_callers_organization(
    database: Database, org_ids: list[str]
) -> None:
    o, _, repository = _build(database)
    caller_a, caller_b = _caller(org_ids), _caller(org_ids)
    req = NameCategoryRequest(text="rice")
    res = await o.suggest_name_category(caller_a, req, idempotency_key="k", correlation_id="c")
    # Same key from another organization is a distinct request, not a replay.
    other = await o.suggest_name_category(caller_b, req, idempotency_key="k", correlation_id="c")
    assert not other.replayed
    assert other.response.analysis_id != res.response.analysis_id
    stored = await repository.get(caller_a.organization_id, res.response.analysis_id)
    assert stored is not None and stored.organization_id == caller_a.organization_id
    assert stored.requested_by_user_id == caller_a.user_id
    assert await repository.get(caller_b.organization_id, res.response.analysis_id) is None
