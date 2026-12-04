"""Confirmation recording tests (task 11.1). In-memory repository double."""

from __future__ import annotations

import json
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from app.core.auth import InMemoryAuthVerifier
from app.core.config import Settings
from app.infrastructure.analysis_repository import ConfirmationAlreadyRecorded
from app.main import create_app
from app.schemas.analysis import Confirmation
from app.services.confirmation import ConfirmationService

ORG = "11111111-1111-4111-8111-111111111111"
OTHER_ORG = "33333333-3333-4333-8333-333333333333"
USER = "22222222-2222-4222-8222-222222222222"
ANALYSIS = "44444444-4444-4444-8444-444444444444"


class MemoryRepo:
    """Analyses keyed by (organization, analysis id), mirroring the tenant-scoped SQL."""

    def __init__(self) -> None:
        self.analyses = {(ORG, ANALYSIS)}
        self.confirmations: dict[str, Confirmation] = {}

    async def insert_confirmation(
        self, organization_id: str, analysis_id: str, confirmation: Confirmation
    ) -> bool:
        if (organization_id, analysis_id) not in self.analyses:
            return False
        if analysis_id in self.confirmations:
            raise ConfirmationAlreadyRecorded
        self.confirmations[analysis_id] = confirmation
        return True


def _headers(org: str = ORG, role: str = "DONOR_ADMIN") -> dict[str, str]:
    return {
        "Authorization": "Bearer tok",
        "x-pl-membership": json.dumps({"organizationId": org, "role": role, "status": "ACTIVE"}),
    }


@pytest.fixture
def wired() -> Iterator[tuple[TestClient, MemoryRepo]]:
    app = create_app(Settings.from_env({}))
    verifier = InMemoryAuthVerifier()
    verifier.add_token("tok", USER)
    app.state.auth_verifier = verifier
    repo = MemoryRepo()
    app.state.confirmation_service = ConfirmationService(repo)
    with TestClient(app) as client:
        yield client, repo


def _url(analysis_id: str = ANALYSIS) -> str:
    return f"/api/v1/ai/analyses/{analysis_id}/confirmation"


def test_accept_records_server_identity_and_no_store(
    wired: tuple[TestClient, MemoryRepo],
) -> None:
    client, repo = wired
    resp = client.post(_url(), json={"decision": "accepted"}, headers=_headers())
    assert resp.status_code == 201
    assert resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert body["confirmed_by_user_id"] == USER
    assert body["decision"] == "accepted"
    assert repo.confirmations[ANALYSIS].confirmed_by_user_id == USER


def test_edited_records_field_names(wired: tuple[TestClient, MemoryRepo]) -> None:
    client, repo = wired
    resp = client.post(
        _url(),
        json={"decision": "edited_then_accepted", "edited_fields": ["name", "category"]},
        headers=_headers(),
    )
    assert resp.status_code == 201
    assert repo.confirmations[ANALYSIS].edited_fields == ("category", "name")


def test_rejected_is_recorded(wired: tuple[TestClient, MemoryRepo]) -> None:
    client, repo = wired
    assert client.post(_url(), json={"decision": "rejected"}, headers=_headers()).status_code == 201
    assert repo.confirmations[ANALYSIS].decision == "rejected"


def test_second_confirmation_is_409(wired: tuple[TestClient, MemoryRepo]) -> None:
    client, repo = wired
    client.post(_url(), json={"decision": "accepted"}, headers=_headers())
    resp = client.post(_url(), json={"decision": "rejected"}, headers=_headers())
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "CONFIRMATION_ALREADY_RECORDED"
    assert repo.confirmations[ANALYSIS].decision == "accepted"


def test_other_organization_gets_not_found_same_as_missing(
    wired: tuple[TestClient, MemoryRepo],
) -> None:
    client, repo = wired
    other = client.post(_url(), json={"decision": "accepted"}, headers=_headers(org=OTHER_ORG))
    missing = client.post(
        _url("55555555-5555-4555-8555-555555555555"),
        json={"decision": "accepted"},
        headers=_headers(),
    )
    assert other.status_code == missing.status_code == 404
    assert other.json()["error"]["code"] == missing.json()["error"]["code"] == "NOT_FOUND"
    assert repo.confirmations == {}


def test_malformed_id_is_not_found(wired: tuple[TestClient, MemoryRepo]) -> None:
    client, _ = wired
    resp = client.post(_url("not-a-uuid"), json={"decision": "accepted"}, headers=_headers())
    assert resp.status_code == 404


@pytest.mark.parametrize(
    "payload",
    [
        {"decision": "edited_then_accepted"},
        {"decision": "edited_then_accepted", "edited_fields": []},
        {"decision": "accepted", "edited_fields": ["name"]},
        {"decision": "maybe"},
        {"decision": "accepted", "confirmed_by_user_id": "evil"},
        {"decision": "accepted", "confirmed_at": "2020-01-01T00:00:00Z"},
        {"decision": "edited_then_accepted", "edited_fields": ["a b"]},
    ],
)
def test_invalid_bodies_are_rejected(
    wired: tuple[TestClient, MemoryRepo], payload: dict[str, object]
) -> None:
    client, repo = wired
    resp = client.post(_url(), json=payload, headers=_headers())
    assert resp.status_code == 422
    assert repo.confirmations == {}


def test_requires_authentication_and_donor_role(wired: tuple[TestClient, MemoryRepo]) -> None:
    client, _ = wired
    assert client.post(_url(), json={"decision": "accepted"}).status_code == 401
    resp = client.post(_url(), json={"decision": "accepted"}, headers=_headers(role="NGO_ADMIN"))
    assert resp.status_code == 403


def test_unavailable_without_store() -> None:
    app = create_app(Settings.from_env({}))
    verifier = InMemoryAuthVerifier()
    verifier.add_token("tok", USER)
    app.state.auth_verifier = verifier
    with TestClient(app) as client:
        resp = client.post(_url(), json={"decision": "accepted"}, headers=_headers())
    assert resp.status_code == 503


def test_route_in_generated_schema(wired: tuple[TestClient, MemoryRepo]) -> None:
    client, _ = wired
    assert "/api/v1/ai/analyses/{analysis_id}/confirmation" in client.app.openapi()["paths"]  # type: ignore[attr-defined]
