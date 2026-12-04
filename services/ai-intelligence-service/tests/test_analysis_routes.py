"""Route wiring tests for the four Analysis_Operations (task 10.2). In-memory doubles only."""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.auth import InMemoryAuthVerifier
from app.core.config import AiPolicyConfig, BackoffConfig, QuotaPolicy, Settings
from app.main import create_app
from app.providers.base import ProviderError
from app.providers.chain import BackoffPolicy
from app.providers.factory import ProviderChainPlan
from app.providers.stub import StubProvider
from app.schemas.analysis import AiAnalysisRecord, AnalysisOperation
from app.schemas.suggestion import (
    DescriptionRequest,
    DescriptionSuggestion,
    ImageAnalysisRequest,
    ListingSuggestion,
    NameCategoryRequest,
    SuggestedItem,
    SuggestionRequest,
)
from app.services import analysis_orchestrator as orch
from app.services.analysis_orchestrator import AnalysisOrchestrator, contains_claim
from app.services.image_reference import InMemoryImageReferenceValidator
from app.services.quota import InMemoryQuotaGate

ORG = "11111111-1111-4111-8111-111111111111"
USER = "22222222-2222-4222-8222-222222222222"
OPS: tuple[AnalysisOperation, ...] = (
    "IMAGE_FOOD_ANALYSIS",
    "NAME_CATEGORY_SUGGESTION",
    "DESCRIPTION_GENERATION",
    "STRUCTURED_LISTING_SUGGESTION",
)
BODIES: dict[str, dict[str, str]] = {
    "analyze-food-image": {},  # filled in by the fixture with a valid reference
    "suggest-name-category": {"text": "tray of vegetable biryani"},
    "generate-description": {"name": "Vegetable biryani"},
    "suggest-listing": {"description": "tray of vegetable biryani"},
}


@dataclass(frozen=True)
class _Outcome:
    record: AiAnalysisRecord
    replayed: bool


class _MemoryIdempotency:
    def __init__(self) -> None:
        self.rows: dict[tuple[str, str, str], AiAnalysisRecord] = {}

    async def lookup(self, org: str, user: str, key: str) -> AiAnalysisRecord | None:
        return self.rows.get((org, user, key))

    async def insert_or_replay(
        self, record: AiAnalysisRecord, *, idempotency_key: str, correlation_id: str
    ) -> _Outcome:
        k = (record.organization_id, record.requested_by_user_id, idempotency_key)
        if k in self.rows:
            return _Outcome(self.rows[k], True)
        self.rows[k] = record
        return _Outcome(record, False)


def _policy(limit: int = 50) -> AiPolicyConfig:
    return AiPolicyConfig(
        per_provider_timeout_ms={"stub": 1000},
        max_attempts_per_provider=1,
        low_confidence_threshold=0.5,
        quota_policies={op: QuotaPolicy(limit=limit, window_seconds=60) for op in OPS},
        provider_backoff=BackoffConfig(base_delay_ms=0, factor=1, max_delay_ms=0),
    )


def _authed_app(settings: Settings) -> FastAPI:
    app = create_app(settings)
    verifier = InMemoryAuthVerifier()
    verifier.add_token("tok", USER)
    app.state.auth_verifier = verifier
    return app


def _wire(settings: Settings) -> tuple[TestClient, InMemoryImageReferenceValidator]:
    app = _authed_app(settings)
    images = InMemoryImageReferenceValidator()
    app.state.orchestrator = AnalysisOrchestrator(
        settings=settings,
        quota=InMemoryQuotaGate(settings.policy.quota_policies or {}),
        idempotency=_MemoryIdempotency(),
        image_references=images,
        backoff=BackoffPolicy(base_delay_ms=0, factor=1.0, max_delay_ms=0),
    )
    app.state.orchestrator_error = None
    return TestClient(app), images


def _headers(key: str | None = "k1") -> dict[str, str]:
    headers = {
        "Authorization": "Bearer tok",
        "x-pl-membership": json.dumps(
            {"organizationId": ORG, "role": "DONOR_ADMIN", "status": "ACTIVE"}
        ),
        "x-correlation-id": "corr-1",
    }
    if key is not None:
        headers["Idempotency-Key"] = key
    return headers


@pytest.fixture
def wired() -> Iterator[tuple[TestClient, InMemoryImageReferenceValidator]]:
    client, images = _wire(Settings(policy=_policy()))
    with client:
        yield client, images


def _body(name: str, images: InMemoryImageReferenceValidator) -> dict[str, str]:
    if name == "analyze-food-image":
        return {"image_reference": images.issue("img-1", ORG)}
    return BODIES[name]


@pytest.mark.parametrize("name", list(BODIES))
def test_success_has_no_store_and_correlation(
    wired: tuple[TestClient, InMemoryImageReferenceValidator], name: str
) -> None:
    client, images = wired
    res = client.post(f"/api/v1/ai/{name}", json=_body(name, images), headers=_headers())
    assert res.status_code == 200
    assert res.headers["cache-control"] == "no-store"
    assert res.headers["x-correlation-id"] == "corr-1"
    assert res.json()["analysis_id"]


@pytest.mark.parametrize("name", list(BODIES))
def test_missing_idempotency_key(
    wired: tuple[TestClient, InMemoryImageReferenceValidator], name: str
) -> None:
    client, images = wired
    res = client.post(f"/api/v1/ai/{name}", json=_body(name, images), headers=_headers(None))
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "IDEMPOTENCY_KEY_REQUIRED"
    assert res.headers["cache-control"] == "no-store"
    assert res.json()["error"]["correlationId"] == "corr-1"


def test_replay_returns_same_analysis(
    wired: tuple[TestClient, InMemoryImageReferenceValidator],
) -> None:
    client, _ = wired
    url = "/api/v1/ai/suggest-name-category"
    first = client.post(url, json=BODIES["suggest-name-category"], headers=_headers("same"))
    second = client.post(url, json=BODIES["suggest-name-category"], headers=_headers("same"))
    assert first.json()["analysis_id"] == second.json()["analysis_id"]


def test_requires_authentication(wired: tuple[TestClient, InMemoryImageReferenceValidator]) -> None:
    client, _ = wired
    res = client.post("/api/v1/ai/suggest-listing", json=BODIES["suggest-listing"])
    assert res.status_code == 401
    assert res.headers["cache-control"] == "no-store"


def test_invalid_body_is_validation_error(
    wired: tuple[TestClient, InMemoryImageReferenceValidator],
) -> None:
    client, _ = wired
    res = client.post("/api/v1/ai/suggest-listing", json={}, headers=_headers())
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "VALIDATION_FAILED"


def test_invalid_image_reference(wired: tuple[TestClient, InMemoryImageReferenceValidator]) -> None:
    client, _ = wired
    res = client.post(
        "/api/v1/ai/analyze-food-image", json={"image_reference": "bogus"}, headers=_headers()
    )
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "IMAGE_REFERENCE_INVALID"


def test_quota_exceeded_sets_retry_after() -> None:
    client, _ = _wire(Settings(policy=_policy(limit=1)))
    with client:
        url = "/api/v1/ai/suggest-name-category"
        body = BODIES["suggest-name-category"]
        assert client.post(url, json=body, headers=_headers("a")).status_code == 200
        res = client.post(url, json=body, headers=_headers("b"))
    assert res.status_code == 429
    assert res.json()["error"]["code"] == "AI_QUOTA_EXCEEDED"
    assert int(res.headers["retry-after"]) >= 1
    assert res.headers["cache-control"] == "no-store"


def test_without_database_routes_return_stable_503_and_health_works() -> None:
    with TestClient(_authed_app(Settings(policy=_policy()))) as client:
        assert client.get("/health").status_code == 200
        res = client.post(
            "/api/v1/ai/suggest-listing", json=BODIES["suggest-listing"], headers=_headers()
        )
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "SERVICE_UNAVAILABLE"


def test_unset_backoff_is_policy_not_configured() -> None:
    settings = Settings(
        policy=_policy().model_copy(update={"provider_backoff": None}),
        database_url="postgresql://ai_rt:pw@localhost:5432/db",  # type: ignore[arg-type]
    )
    with TestClient(_authed_app(settings)) as client:
        res = client.post(
            "/api/v1/ai/suggest-listing", json=BODIES["suggest-listing"], headers=_headers()
        )
        assert client.get("/health").status_code == 200
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "POLICY_NOT_CONFIGURED"


# ----------------------------------------------------------------- task 10.3 additions


def _wire_with_store(
    settings: Settings,
) -> tuple[TestClient, _MemoryIdempotency, InMemoryImageReferenceValidator]:
    app = _authed_app(settings)
    images = InMemoryImageReferenceValidator()
    store = _MemoryIdempotency()
    app.state.orchestrator = AnalysisOrchestrator(
        settings=settings,
        quota=InMemoryQuotaGate(settings.policy.quota_policies or {}),
        idempotency=store,
        image_references=images,
        backoff=BackoffPolicy(base_delay_ms=0, factor=1.0, max_delay_ms=0),
    )
    app.state.orchestrator_error = None
    return TestClient(app), store, images


class _DownProvider(StubProvider):
    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        raise ProviderError("AI_PROVIDER_UNAVAILABLE")

    async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion:
        raise ProviderError("AI_PROVIDER_UNAVAILABLE")

    async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
        raise ProviderError("AI_PROVIDER_UNAVAILABLE")

    async def generate_description(self, request: DescriptionRequest) -> DescriptionSuggestion:
        raise ProviderError("AI_PROVIDER_UNAVAILABLE")


class _ScriptedProvider(StubProvider):
    def __init__(self, listing: ListingSuggestion, description: DescriptionSuggestion) -> None:
        self._listing = listing
        self._description = description

    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        return self._listing

    async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion:
        return self._listing

    async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
        return self._listing

    async def generate_description(self, request: DescriptionRequest) -> DescriptionSuggestion:
        return self._description


def _use_provider(monkeypatch: pytest.MonkeyPatch, provider: StubProvider) -> None:
    def fake(settings: Settings, operation: AnalysisOperation, **_: Any) -> ProviderChainPlan:
        return ProviderChainPlan(operation, (provider,), 1000, 1)

    monkeypatch.setattr(orch, "create_provider_chain", fake)


@pytest.mark.parametrize("name", list(BODIES))
def test_all_providers_failing_still_returns_200_for_manual_listing(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    _use_provider(monkeypatch, _DownProvider())
    client, store, images = _wire_with_store(Settings(policy=_policy()))
    with client:
        res = client.post(f"/api/v1/ai/{name}", json=_body(name, images), headers=_headers())
    assert res.status_code == 200
    assert res.headers["cache-control"] == "no-store"
    body = res.json()
    assert body["result"]["uncertainty"] == "provider_unavailable"
    assert "error" not in body
    (rec,) = store.rows.values()
    assert rec.outcome == "provider_unavailable"


@pytest.mark.parametrize("uncertainty", ["unknown_item", "no_suggestion"])
def test_unknown_item_returns_uncertainty_without_a_guess(
    monkeypatch: pytest.MonkeyPatch, uncertainty: Any
) -> None:
    item = SuggestedItem(name="Mystery", confidence=0.99, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.99, uncertainty=uncertainty, provider="stub"
    )
    desc = DescriptionSuggestion(description="", confidence=0.0, uncertainty=uncertainty)
    _use_provider(monkeypatch, _ScriptedProvider(listing, desc))
    client, _, _ = _wire_with_store(Settings(policy=_policy()))
    with client:
        res = client.post(
            "/api/v1/ai/suggest-name-category",
            json=BODIES["suggest-name-category"],
            headers=_headers(),
        )
    result = res.json()["result"]
    assert result["uncertainty"] in ("unknown_item", "no_suggestion")
    assert result["items"] == [] and result["overall_confidence"] == 0.0


def test_low_confidence_suggestion_is_flagged(monkeypatch: pytest.MonkeyPatch) -> None:
    item = SuggestedItem(name="Rice", confidence=0.2, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.2, uncertainty="none", provider="stub"
    )
    desc = DescriptionSuggestion(description="Plain rice", confidence=0.2, uncertainty="none")
    _use_provider(monkeypatch, _ScriptedProvider(listing, desc))
    client, _, _ = _wire_with_store(Settings(policy=_policy()))
    with client:
        res = client.post(
            "/api/v1/ai/suggest-listing", json=BODIES["suggest-listing"], headers=_headers()
        )
    result = res.json()["result"]
    assert result["uncertainty"] == "low_confidence"
    assert result["name_suggestion"]["uncertainty"] == "low_confidence"


@pytest.mark.parametrize("name", ["Fresh bread", "Rice 5 kg", "Dal kept at 4 °C", "Safe to eat"])
def test_response_body_has_no_claims_from_provider(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    item = SuggestedItem(name=name, confidence=0.9, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.9, uncertainty="none", provider="stub"
    )
    desc = DescriptionSuggestion(description=name, confidence=0.9, uncertainty="none")
    _use_provider(monkeypatch, _ScriptedProvider(listing, desc))
    client, _, images = _wire_with_store(Settings(policy=_policy()))
    with client:
        for n in BODIES:
            res = client.post(f"/api/v1/ai/{n}", json=_body(n, images), headers=_headers(n))
            assert res.status_code == 200
            assert not contains_claim(json.dumps(res.json()["result"]))
            assert name not in res.text


def test_quota_exhaustion_is_per_operation_and_replay_is_free() -> None:
    client, store, _ = _wire_with_store(Settings(policy=_policy(limit=1)))
    url = "/api/v1/ai/suggest-name-category"
    body = BODIES["suggest-name-category"]
    with client:
        assert client.post(url, json=body, headers=_headers("a")).status_code == 200
        # Replay of the same key does not consume quota (limit is 1).
        assert client.post(url, json=body, headers=_headers("a")).status_code == 200
        assert client.post(url, json=body, headers=_headers("b")).status_code == 429
        other = client.post(
            "/api/v1/ai/generate-description",
            json=BODIES["generate-description"],
            headers=_headers("c"),
        )
    assert other.status_code == 200
    assert len(store.rows) == 2


def test_invalid_image_reference_is_rejected_without_a_record() -> None:
    client, store, images = _wire_with_store(Settings(policy=_policy()))
    foreign = images.issue("img-9", "99999999-9999-4999-8999-999999999999")
    with client:
        for ref in ("bogus", foreign):
            res = client.post(
                "/api/v1/ai/analyze-food-image", json={"image_reference": ref}, headers=_headers()
            )
            assert res.status_code == 422
            assert res.json()["error"]["code"] == "IMAGE_REFERENCE_INVALID"
            assert res.headers["cache-control"] == "no-store"
    assert store.rows == {}


def test_organization_comes_from_auth_context_not_client_input() -> None:
    client, store, _ = _wire_with_store(Settings(policy=_policy()))
    forged = "99999999-9999-4999-8999-999999999999"
    with client:
        # A client-supplied organization in the body is rejected (extra fields are forbidden).
        res = client.post(
            "/api/v1/ai/suggest-name-category",
            json={"text": "rice", "organization_id": forged},
            headers=_headers(),
        )
        assert res.status_code == 422
        # Forged organization headers and query parameters are ignored.
        headers = _headers("ok") | {"x-organization-id": forged}
        res = client.post(
            f"/api/v1/ai/suggest-name-category?organization_id={forged}",
            json=BODIES["suggest-name-category"],
            headers=headers,
        )
    assert res.status_code == 200
    (rec,) = store.rows.values()
    assert rec.organization_id == ORG and rec.requested_by_user_id == USER


def test_non_donor_role_cannot_use_analysis_routes() -> None:
    client, store, _ = _wire_with_store(Settings(policy=_policy()))
    headers = _headers()
    headers["x-pl-membership"] = json.dumps(
        {"organizationId": ORG, "role": "NGO_ADMIN", "status": "ACTIVE"}
    )
    with client:
        res = client.post(
            "/api/v1/ai/suggest-listing", json=BODIES["suggest-listing"], headers=headers
        )
    assert res.status_code == 403
    assert store.rows == {}
