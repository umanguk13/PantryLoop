"""Repository integration tests against real PostgreSQL as ai_rt (task 8.4, AC-010, AC-012).

Covers: insert/read round trip including jsonb, usage_metadata absent vs. present,
tenant scoping, and the exactly-once confirmation (no UPDATE).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import psycopg
import pytest

from app.infrastructure.analysis_repository import (
    AnalysisRepository,
    ConfirmationAlreadyRecorded,
)
from app.infrastructure.db import Database
from app.schemas.analysis import AiAnalysisRecord, Confirmation, ModelMetadata, UsageMetadata
from app.schemas.suggestion import (
    DescriptionSuggestion,
    ListingSuggestion,
    StructuredListingSuggestion,
    SuggestedItem,
)

pytestmark = pytest.mark.integration

CREATED = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)


def make_record(
    org: str,
    *,
    usage: UsageMetadata | None = None,
    suggestion: ListingSuggestion
    | DescriptionSuggestion
    | StructuredListingSuggestion
    | None = None,
    outcome: str = "suggested",
    uncertainty: str = "none",
    created_at: datetime = CREATED,
    analysis_id: str | None = None,
    user_id: str | None = None,
) -> AiAnalysisRecord:
    return AiAnalysisRecord.model_validate(
        {
            "analysis_id": analysis_id or str(uuid.uuid4()),
            "organization_id": org,
            "requested_by_user_id": user_id or str(uuid.uuid4()),
            "operation": "NAME_CATEGORY_SUGGESTION",
            "image_reference_id": "img-opaque-1",
            "model_metadata": ModelMetadata(provider="stub", model="stub-1", model_version="1"),
            "usage_metadata": usage,
            "outcome": outcome,
            "suggestion": suggestion,
            "confidence": 0.5,
            "uncertainty": uncertainty,
            "created_at": created_at,
        }
    )


def listing() -> ListingSuggestion:
    return ListingSuggestion(
        items=[
            SuggestedItem(
                name="Dal \u0aa6\u0abe\u0ab3",
                category_hint="cooked",
                confidence=0.8,
                uncertainty="none",
            )
        ],
        overall_confidence=0.8,
        uncertainty="none",
        provider="stub",
    )


async def test_round_trip_with_jsonb_and_usage_metadata(
    database: Database, org_ids: list[str]
) -> None:
    org = str(uuid.uuid4())
    org_ids.append(org)
    usage = UsageMetadata(input_units=10, output_units=4, estimated_cost=0.25, cost_currency="INR")
    record = make_record(org, usage=usage, suggestion=listing())
    repo = AnalysisRepository(database)

    await repo.insert_record(record, correlation_id="corr-rt-1")
    stored = await repo.get(org, record.analysis_id)

    assert stored == record
    assert stored is not None
    assert stored.usage_metadata == usage
    assert isinstance(stored.suggestion, ListingSuggestion)
    assert stored.suggestion.items[0].name == "Dal \u0aa6\u0abe\u0ab3"


async def test_usage_metadata_absent_stays_null(database: Database, org_ids: list[str]) -> None:
    org = str(uuid.uuid4())
    org_ids.append(org)
    record = make_record(org, usage=None, suggestion=None, outcome="uncertain")
    repo = AnalysisRepository(database)

    await repo.insert_record(record, correlation_id="corr-rt-2")
    stored = await repo.get(org, record.analysis_id)

    assert stored is not None
    assert stored.usage_metadata is None
    assert stored.suggestion is None


async def test_provider_unavailable_uncertainty_round_trips(
    database: Database, org_ids: list[str]
) -> None:
    org = str(uuid.uuid4())
    org_ids.append(org)
    record = make_record(
        org, outcome="provider_unavailable", uncertainty="provider_unavailable", suggestion=None
    )
    repo = AnalysisRepository(database)

    await repo.insert_record(record, correlation_id="corr-rt-3")

    stored = await repo.get(org, record.analysis_id)
    assert stored is not None
    assert stored.uncertainty == "provider_unavailable"


@pytest.mark.parametrize("kind", ["description", "structured"])
async def test_other_suggestion_shapes_round_trip(
    database: Database, org_ids: list[str], kind: str
) -> None:
    org = str(uuid.uuid4())
    org_ids.append(org)
    description = DescriptionSuggestion(
        description="Fresh rotis", confidence=0.6, uncertainty="none"
    )
    suggestion: DescriptionSuggestion | StructuredListingSuggestion
    if kind == "description":
        suggestion = description
    else:
        suggestion = StructuredListingSuggestion(
            name_suggestion=listing().items[0],
            description_suggestion=description,
            overall_confidence=0.7,
            uncertainty="low_confidence",
            provider="stub",
        )
    record = make_record(org, suggestion=suggestion)
    repo = AnalysisRepository(database)

    await repo.insert_record(record, correlation_id="corr-rt-4")

    stored = await repo.get(org, record.analysis_id)
    assert stored is not None
    assert stored.suggestion == suggestion


async def test_other_organization_gets_not_found(database: Database, org_ids: list[str]) -> None:
    org, other = str(uuid.uuid4()), str(uuid.uuid4())
    org_ids.extend([org, other])
    record = make_record(org, suggestion=listing())
    repo = AnalysisRepository(database)
    await repo.insert_record(record, correlation_id="corr-rt-5")

    assert await repo.get(other, record.analysis_id) is None
    assert await repo.list_for_organization(other, limit=10) == []
    outsider = Confirmation(
        decision="accepted", confirmed_by_user_id=str(uuid.uuid4()), confirmed_at=CREATED
    )
    assert await repo.insert_confirmation(other, record.analysis_id, outsider) is False
    stored = await repo.get(org, record.analysis_id)
    assert stored is not None
    assert stored.confirmation is None


async def test_list_is_scoped_newest_first_with_cursor(
    database: Database, org_ids: list[str]
) -> None:
    org = str(uuid.uuid4())
    org_ids.append(org)
    repo = AnalysisRepository(database)
    records = [
        make_record(org, suggestion=listing(), created_at=datetime(2026, 1, day, tzinfo=UTC))
        for day in (1, 2, 3)
    ]
    for r in records:
        await repo.insert_record(r, correlation_id="corr-rt-6")

    first = await repo.list_for_organization(org, limit=2)
    assert [r.analysis_id for r in first] == [records[2].analysis_id, records[1].analysis_id]
    rest = await repo.list_for_organization(
        org, limit=2, after=(first[-1].created_at, first[-1].analysis_id)
    )
    assert [r.analysis_id for r in rest] == [records[0].analysis_id]


async def test_confirmation_exactly_once_and_never_updated(
    database: Database, org_ids: list[str]
) -> None:
    org = str(uuid.uuid4())
    org_ids.append(org)
    record = make_record(org, suggestion=listing())
    repo = AnalysisRepository(database)
    await repo.insert_record(record, correlation_id="corr-rt-7")
    user = str(uuid.uuid4())
    first = Confirmation(
        decision="edited_then_accepted",
        edited_fields=("name", "description"),
        confirmed_by_user_id=user,
        confirmed_at=CREATED,
    )
    second = Confirmation(decision="rejected", confirmed_by_user_id=user, confirmed_at=CREATED)

    assert await repo.insert_confirmation(org, record.analysis_id, first) is True
    with pytest.raises(ConfirmationAlreadyRecorded):
        await repo.insert_confirmation(org, record.analysis_id, second)

    stored = await repo.get(org, record.analysis_id)
    assert stored is not None
    assert stored.confirmation == first  # the first decision is untouched


async def test_runtime_role_cannot_update_the_stored_record(
    database: Database, org_ids: list[str], rt_conn: psycopg.Connection[tuple[object, ...]]
) -> None:
    org = str(uuid.uuid4())
    org_ids.append(org)
    record = make_record(org, suggestion=listing())
    await AnalysisRepository(database).insert_record(record, correlation_id="corr-rt-8")

    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        rt_conn.execute(
            "UPDATE ai.ai_analysis_record SET confidence = 1 WHERE analysis_id = %s",
            (record.analysis_id,),
        )
