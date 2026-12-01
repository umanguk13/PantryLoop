"""Confirmation behaviour not covered by test_confirmation_service.py (task 11.3).

Covers FR-072, FR-073, AC-011: identity and time are server-set, isolation between
organizations, and response shape. The in-memory repository double is reused.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from app.core.auth import InMemoryAuthVerifier
from app.core.config import Settings
from app.main import create_app
from app.services.confirmation import ConfirmationResponse, ConfirmationService
from tests.test_confirmation_service import (
    ANALYSIS,
    ORG,
    OTHER_ORG,
    USER,
    MemoryRepo,
    _headers,
    _url,
)

FIXED = datetime(2030, 5, 6, 7, 8, 9, tzinfo=UTC)
FORBIDDEN = re.compile(
    r"safe|safety|expir|temperature|temp_|quantity|qty|contaminat|allergen|eligib"
    r"|bytes|signed|raw|provider_error",
    re.IGNORECASE,
)


@pytest.fixture
def wired() -> Iterator[tuple[TestClient, MemoryRepo]]:
    app = create_app(Settings.from_env({}))
    verifier = InMemoryAuthVerifier()
    verifier.add_token("tok", USER)
    app.state.auth_verifier = verifier
    repo = MemoryRepo()
    app.state.confirmation_service = ConfirmationService(repo, clock=lambda: FIXED)
    with TestClient(app) as client:
        yield client, repo


def test_time_comes_from_the_server_clock(wired: tuple[TestClient, MemoryRepo]) -> None:
    client, repo = wired
    resp = client.post(_url(), json={"decision": "accepted"}, headers=_headers())
    assert resp.status_code == 201
    assert repo.confirmations[ANALYSIS].confirmed_at == FIXED
    assert datetime.fromisoformat(resp.json()["confirmed_at"]) == FIXED


def test_identity_comes_from_the_token_not_headers_or_query(
    wired: tuple[TestClient, MemoryRepo],
) -> None:
    client, repo = wired
    headers = _headers() | {"x-user-id": "evil", "x-pl-user-id": "evil"}
    resp = client.post(
        _url() + "?confirmed_by_user_id=evil&confirmed_at=2001-01-01T00:00:00Z",
        json={"decision": "accepted"},
        headers=headers,
    )
    assert resp.status_code == 201
    assert repo.confirmations[ANALYSIS].confirmed_by_user_id == USER
    assert repo.confirmations[ANALYSIS].confirmed_at == FIXED


@pytest.mark.parametrize("field", ["confirmed_by_user_id", "confirmed_at", "organization_id"])
def test_client_supplied_server_fields_are_rejected_and_nothing_recorded(
    wired: tuple[TestClient, MemoryRepo], field: str
) -> None:
    client, repo = wired
    resp = client.post(_url(), json={"decision": "accepted", field: "x"}, headers=_headers())
    assert resp.status_code == 422
    assert repo.confirmations == {}


def test_other_organization_attempt_does_not_consume_the_confirmation(
    wired: tuple[TestClient, MemoryRepo],
) -> None:
    client, repo = wired
    foreign = client.post(_url(), json={"decision": "rejected"}, headers=_headers(OTHER_ORG))
    assert foreign.status_code == 404
    assert repo.confirmations == {}
    owner = client.post(_url(), json={"decision": "accepted"}, headers=_headers(ORG))
    assert owner.status_code == 201


def test_foreign_and_missing_responses_are_indistinguishable(
    wired: tuple[TestClient, MemoryRepo],
) -> None:
    client, _ = wired
    foreign = client.post(_url(), json={"decision": "accepted"}, headers=_headers(OTHER_ORG))
    missing = client.post(
        _url("55555555-5555-4555-8555-555555555555"),
        json={"decision": "accepted"},
        headers=_headers(OTHER_ORG),
    )
    foreign_error = {k: v for k, v in foreign.json()["error"].items() if k != "correlationId"}
    missing_error = {k: v for k, v in missing.json()["error"].items() if k != "correlationId"}
    assert foreign.status_code == missing.status_code == 404
    assert foreign_error == missing_error
    assert ANALYSIS not in foreign.text


def test_platform_admin_is_forbidden_and_records_nothing(
    wired: tuple[TestClient, MemoryRepo],
) -> None:
    client, repo = wired
    resp = client.post(
        _url(), json={"decision": "accepted"}, headers=_headers(role="PLATFORM_ADMIN")
    )
    assert resp.status_code == 403
    assert repo.confirmations == {}


def test_response_shape_is_exact_and_has_no_forbidden_field(
    wired: tuple[TestClient, MemoryRepo],
) -> None:
    client, _ = wired
    body = client.post(
        _url(),
        json={"decision": "edited_then_accepted", "edited_fields": ["name"]},
        headers=_headers(),
    ).json()
    assert set(body) == set(ConfirmationResponse.model_fields)
    assert [k for k in body if FORBIDDEN.search(k)] == []


def test_conflict_response_has_no_private_data(wired: tuple[TestClient, MemoryRepo]) -> None:
    client, _ = wired
    client.post(_url(), json={"decision": "accepted"}, headers=_headers())
    resp = client.post(_url(), json={"decision": "accepted"}, headers=_headers())
    assert resp.status_code == 409
    assert USER not in resp.text and ORG not in resp.text
