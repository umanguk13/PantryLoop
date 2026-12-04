"""Property 15 (task 10.4): every /api/v1/ai/** response carries ``Cache-Control: no-store``.

Covers success, validation error, authentication failure, quota 429, service 503 and
not-found/method errors across the analysis, history and confirmation routes.

**Validates: Requirements SEC-006, API-006, API-007**
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from dataclasses import dataclass

import pytest
from fastapi.testclient import TestClient
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from app.core.auth import InMemoryAuthVerifier
from app.core.config import AiPolicyConfig, BackoffConfig, QuotaPolicy, Settings
from app.main import create_app
from app.providers.chain import BackoffPolicy
from app.schemas.analysis import AiAnalysisRecord, AnalysisOperation
from app.services.analysis_orchestrator import AnalysisOrchestrator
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
    "suggest-name-category": {"text": "tray of vegetable biryani"},
    "generate-description": {"name": "Vegetable biryani"},
    "suggest-listing": {"description": "tray of vegetable biryani"},
}
ANALYSIS_ROUTES = ("analyze-food-image", *BODIES)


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


def _policy(limit: int) -> AiPolicyConfig:
    return AiPolicyConfig(
        per_provider_timeout_ms={"stub": 1000},
        max_attempts_per_provider=1,
        low_confidence_threshold=0.5,
        quota_policies={op: QuotaPolicy(limit=limit, window_seconds=3600) for op in OPS},
        provider_backoff=BackoffConfig(base_delay_ms=0, factor=1, max_delay_ms=0),
    )


def _headers(key: str | None) -> dict[str, str]:
    headers = {
        "Authorization": "Bearer tok",
        "x-pl-membership": json.dumps(
            {"organizationId": ORG, "role": "DONOR_ADMIN", "status": "ACTIVE"}
        ),
    }
    if key is not None:
        headers["Idempotency-Key"] = key
    return headers


def _client(limit: int, *, wired: bool) -> tuple[TestClient, InMemoryImageReferenceValidator]:
    settings_ = Settings(policy=_policy(limit))
    app = create_app(settings_)
    verifier = InMemoryAuthVerifier()
    verifier.add_token("tok", USER)
    app.state.auth_verifier = verifier
    images = InMemoryImageReferenceValidator()
    if wired:
        app.state.orchestrator = AnalysisOrchestrator(
            settings=settings_,
            quota=InMemoryQuotaGate(settings_.policy.quota_policies or {}),
            idempotency=_MemoryIdempotency(),
            image_references=images,
            backoff=BackoffPolicy(base_delay_ms=0, factor=1.0, max_delay_ms=0),
        )
        app.state.orchestrator_error = None
    return TestClient(app), images


@pytest.fixture(scope="module")
def open_client() -> Iterator[tuple[TestClient, InMemoryImageReferenceValidator]]:
    client, images = _client(10_000, wired=True)
    with client:
        yield client, images


@pytest.fixture(scope="module")
def exhausted_client() -> Iterator[TestClient]:
    client, _ = _client(1, wired=True)
    with client:
        for route in BODIES:  # consume the single permitted call of each operation
            res = client.post(
                f"/api/v1/ai/{route}", json=BODIES[route], headers=_headers(f"seed-{route}")
            )
            assert res.status_code == 200
        yield client


@pytest.fixture(scope="module")
def unwired_client() -> Iterator[TestClient]:
    client, _ = _client(10, wired=False)
    with client:
        yield client


_keys = st.text(alphabet="abcdefghijklmnopqrstuvwxyz0123456789-", min_size=1, max_size=24)
_ids = st.uuids().map(str)
_PROP = settings(
    max_examples=40, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture]
)


def _assert_no_store(res_headers: object, status: int) -> None:
    headers = res_headers  # httpx.Headers, case-insensitive
    assert headers["cache-control"] == "no-store", status  # type: ignore[index]


@_PROP
@given(route=st.sampled_from(ANALYSIS_ROUTES), key=_keys)
def test_success_responses_are_no_store(
    open_client: tuple[TestClient, InMemoryImageReferenceValidator], route: str, key: str
) -> None:
    client, images = open_client
    body = (
        {"image_reference": images.issue(f"img-{uuid.uuid4()}", ORG)}
        if route == "analyze-food-image"
        else BODIES[route]
    )
    res = client.post(f"/api/v1/ai/{route}", json=body, headers=_headers(f"{route}-{key}"))
    assert res.status_code == 200
    _assert_no_store(res.headers, res.status_code)


@_PROP
@given(
    route=st.sampled_from(ANALYSIS_ROUTES),
    key=st.one_of(st.none(), _keys),
    body=st.dictionaries(st.text(max_size=8), st.text(max_size=8), max_size=3),
)
def test_validation_errors_are_no_store(
    open_client: tuple[TestClient, InMemoryImageReferenceValidator],
    route: str,
    key: str | None,
    body: dict[str, str],
) -> None:
    client, _ = open_client
    res = client.post(f"/api/v1/ai/{route}", json=body, headers=_headers(key))
    assert res.status_code in (400, 422)
    _assert_no_store(res.headers, res.status_code)


@_PROP
@given(
    route=st.sampled_from(ANALYSIS_ROUTES),
    token=st.one_of(st.none(), st.text(alphabet="abcxyz012", min_size=1, max_size=12)),
)
def test_authentication_failures_are_no_store(
    open_client: tuple[TestClient, InMemoryImageReferenceValidator],
    route: str,
    token: str | None,
) -> None:
    client, _ = open_client
    headers = {"Idempotency-Key": "k"}
    if token is not None:
        headers["Authorization"] = f"Bearer bad-{token}"
    res = client.post(f"/api/v1/ai/{route}", json=BODIES["suggest-listing"], headers=headers)
    assert res.status_code == 401
    _assert_no_store(res.headers, res.status_code)


@_PROP
@given(route=st.sampled_from(list(BODIES)), key=_keys)
def test_quota_429_is_no_store(exhausted_client: TestClient, route: str, key: str) -> None:
    res = exhausted_client.post(
        f"/api/v1/ai/{route}", json=BODIES[route], headers=_headers(f"{route}-new-{key}")
    )
    assert res.status_code == 429
    _assert_no_store(res.headers, res.status_code)


def _body(route: str) -> dict[str, str]:
    if route == "analyze-food-image":
        return {"image_reference": InMemoryImageReferenceValidator().issue("img-1", ORG)}
    return BODIES[route]


@_PROP
@given(route=st.sampled_from(ANALYSIS_ROUTES), key=_keys)
def test_analysis_503_is_no_store(unwired_client: TestClient, route: str, key: str) -> None:
    res = unwired_client.post(f"/api/v1/ai/{route}", json=_body(route), headers=_headers(key))
    assert res.status_code == 503
    _assert_no_store(res.headers, res.status_code)


@_PROP
@given(analysis_id=_ids, limit=st.one_of(st.none(), st.integers(1, 100)))
def test_history_and_confirmation_503_are_no_store(
    unwired_client: TestClient, analysis_id: str, limit: int | None
) -> None:
    suffix = "" if limit is None else f"?limit={limit}"
    responses = [
        unwired_client.get(f"/api/v1/ai/analyses{suffix}", headers=_headers(None)),
        unwired_client.get(f"/api/v1/ai/analyses/{analysis_id}", headers=_headers(None)),
        unwired_client.post(
            f"/api/v1/ai/analyses/{analysis_id}/confirmation",
            json={},
            headers=_headers("c"),
        ),
    ]
    for res in responses:
        assert res.status_code in (422, 503)
        _assert_no_store(res.headers, res.status_code)


@_PROP
@given(
    analysis_id=st.one_of(_ids, st.text(alphabet="abc-123", min_size=1, max_size=12)),
    cursor=st.text(alphabet="abcdef=_-0123", max_size=20),
)
def test_history_failures_are_no_store(
    unwired_client: TestClient, analysis_id: str, cursor: str
) -> None:
    unauth = [
        unwired_client.get("/api/v1/ai/analyses"),
        unwired_client.get(f"/api/v1/ai/analyses/{analysis_id}"),
        unwired_client.get(f"/api/v1/ai/analyses?cursor={cursor}&limit=0", headers=_headers(None)),
    ]
    for res in unauth:
        assert res.status_code in (401, 404, 422, 503)
        _assert_no_store(res.headers, res.status_code)


@_PROP
@given(segment=st.text(alphabet="abcdefghij-", min_size=1, max_size=16))
def test_unknown_routes_and_wrong_methods_are_no_store(
    unwired_client: TestClient, segment: str
) -> None:
    missing = unwired_client.get(f"/api/v1/ai/zz-{segment}", headers=_headers(None))
    wrong_method = unwired_client.get("/api/v1/ai/suggest-listing", headers=_headers(None))
    for res in (missing, wrong_method):
        assert res.status_code in (404, 405)
        _assert_no_store(res.headers, res.status_code)
