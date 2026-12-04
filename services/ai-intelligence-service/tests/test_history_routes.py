"""History read routes (task 11.2). In-memory repository double, no database."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app.api.history_routes import encode_cursor
from app.core.auth import InMemoryAuthVerifier
from app.core.config import AiPolicyConfig, Settings
from app.main import create_app
from app.schemas.analysis import AiAnalysisRecord, ModelMetadata

ORG_A = "11111111-1111-4111-8111-111111111111"
ORG_B = "33333333-3333-4333-8333-333333333333"
USER = "22222222-2222-4222-8222-222222222222"
T0 = datetime(2026, 1, 1, tzinfo=UTC)


def _record(n: int, org: str) -> AiAnalysisRecord:
    return AiAnalysisRecord(
        analysis_id=f"00000000-0000-4000-8000-{n:012d}",
        organization_id=org,
        requested_by_user_id=USER,
        operation="NAME_CATEGORY_SUGGESTION",
        model_metadata=ModelMetadata(provider="stub", model="stub", model_version="1"),
        outcome="uncertain",
        confidence=0.0,
        uncertainty="unknown_item",
        created_at=T0 + timedelta(minutes=n),
    )


class _MemoryRepo:
    def __init__(self, records: list[AiAnalysisRecord]) -> None:
        self.records = records

    async def get(self, organization_id: str, analysis_id: str) -> AiAnalysisRecord | None:
        for r in self.records:
            if r.organization_id == organization_id and r.analysis_id == analysis_id:
                return r
        return None

    async def list_for_organization(
        self, organization_id: str, *, limit: int, after: tuple[datetime, str] | None = None
    ) -> list[AiAnalysisRecord]:
        rows = sorted(
            (r for r in self.records if r.organization_id == organization_id),
            key=lambda r: (r.created_at, r.analysis_id),
            reverse=True,
        )
        if after is not None:
            rows = [r for r in rows if (r.created_at, r.analysis_id) < after]
        return rows[:limit]


def _headers(role: str = "DONOR_ADMIN") -> dict[str, str]:
    return {
        "Authorization": "Bearer tok",
        "x-pl-membership": json.dumps({"organizationId": ORG_A, "role": role, "status": "ACTIVE"}),
    }


@pytest.fixture
def client() -> Iterator[TestClient]:
    settings = Settings(policy=AiPolicyConfig(history_default_limit=2, history_max_limit=3))
    app = create_app(settings)
    verifier = InMemoryAuthVerifier()
    verifier.add_token("tok", USER)
    app.state.auth_verifier = verifier
    app.state.analysis_repository = _MemoryRepo(
        [_record(1, ORG_A), _record(2, ORG_A), _record(3, ORG_A), _record(4, ORG_B)]
    )
    with TestClient(app) as c:
        yield c


def test_get_own_record_no_store(client: TestClient) -> None:
    resp = client.get(f"/api/v1/ai/analyses/{_record(1, ORG_A).analysis_id}", headers=_headers())
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    assert resp.json()["organization_id"] == ORG_A


def test_other_organization_record_is_not_found(client: TestClient) -> None:
    resp = client.get(f"/api/v1/ai/analyses/{_record(4, ORG_B).analysis_id}", headers=_headers())
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "NOT_FOUND"


def test_malformed_id_is_not_found(client: TestClient) -> None:
    assert client.get("/api/v1/ai/analyses/nope", headers=_headers()).status_code == 404


def test_list_paginates_newest_first_without_other_org(client: TestClient) -> None:
    first = client.get("/api/v1/ai/analyses", headers=_headers())
    assert first.status_code == 200
    assert first.headers["cache-control"] == "no-store"
    body = first.json()
    assert [i["analysis_id"][-1] for i in body["items"]] == ["3", "2"]
    assert body["nextCursor"] is not None
    second = client.get(
        "/api/v1/ai/analyses", params={"cursor": body["nextCursor"]}, headers=_headers()
    ).json()
    assert [i["analysis_id"][-1] for i in second["items"]] == ["1"]
    assert second["nextCursor"] is None
    seen = {i["organization_id"] for i in body["items"] + second["items"]}
    assert seen == {ORG_A}


def test_limit_is_capped_by_configuration(client: TestClient) -> None:
    body = client.get("/api/v1/ai/analyses", params={"limit": 50}, headers=_headers()).json()
    assert len(body["items"]) == 3
    assert body["nextCursor"] is None


@pytest.mark.parametrize("bad", ["!!!", encode_cursor(_record(1, ORG_A))[:-3], "bm9waXBl"])
def test_bad_cursor_is_validation_failed(client: TestClient, bad: str) -> None:
    resp = client.get("/api/v1/ai/analyses", params={"cursor": bad}, headers=_headers())
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "VALIDATION_FAILED"


def test_zero_limit_is_rejected(client: TestClient) -> None:
    resp = client.get("/api/v1/ai/analyses", params={"limit": 0}, headers=_headers())
    assert resp.status_code == 422


def test_platform_admin_is_not_admitted(client: TestClient) -> None:
    resp = client.get("/api/v1/ai/analyses", headers=_headers("PLATFORM_ADMIN"))
    assert resp.status_code == 403


def test_requires_authentication(client: TestClient) -> None:
    assert client.get("/api/v1/ai/analyses").status_code == 401


def test_response_has_no_forbidden_fields(client: TestClient) -> None:
    text = client.get("/api/v1/ai/analyses", headers=_headers()).text.lower()
    for word in ("signed", "image_bytes", "raw_error", "provider_error"):
        assert word not in text


def test_routes_in_generated_schema() -> None:
    paths = create_app(Settings()).openapi()["paths"]
    assert "/api/v1/ai/analyses" in paths
    assert "/api/v1/ai/analyses/{analysis_id}" in paths
