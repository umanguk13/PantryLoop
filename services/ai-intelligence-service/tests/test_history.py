"""History behaviour not covered by test_history_routes.py (task 11.3).

Covers FR-074, FR-075, NFR-006, AC-012: isolation without an existence leak, stable and
complete pagination (including identical timestamps), response shape. PLATFORM_ADMIN
cross-organization reads are deferred by Product Owner decision, so admins get 403.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from contextlib import contextmanager

import pytest
from fastapi.testclient import TestClient

from app.core.auth import InMemoryAuthVerifier
from app.core.config import AiPolicyConfig, Settings
from app.main import create_app
from app.schemas.analysis import AiAnalysisRecord, Confirmation
from tests.test_history_routes import ORG_A, ORG_B, T0, USER, _headers, _MemoryRepo, _record

FORBIDDEN = re.compile(
    r"safe|safety|expir|temperature|temp_|quantity|qty|contaminat|allergen|eligib"
    r"|bytes|signed|raw|provider_error",
    re.IGNORECASE,
)


def _keys(value: object) -> Iterator[str]:
    if isinstance(value, dict):
        for k, v in value.items():
            yield str(k)
            yield from _keys(v)
    elif isinstance(value, list):
        for v in value:
            yield from _keys(v)


def _tied(n: int, org: str) -> AiAnalysisRecord:
    """Record whose created_at equals every other tied record (exercises the id tie-break)."""
    return _record(n, org).model_copy(update={"created_at": T0})


@contextmanager
def _client(records: list[AiAnalysisRecord], limit: int = 3) -> Iterator[TestClient]:
    settings = Settings(policy=AiPolicyConfig(history_default_limit=limit, history_max_limit=50))
    app = create_app(settings)
    verifier = InMemoryAuthVerifier()
    verifier.add_token("tok", USER)
    app.state.auth_verifier = verifier
    app.state.analysis_repository = _MemoryRepo(records)
    with TestClient(app) as c:
        yield c


@pytest.fixture
def many() -> Iterator[TestClient]:
    own = [_record(n, ORG_A) for n in range(1, 11)]
    with _client(own + [_record(n, ORG_B) for n in range(11, 16)]) as c:
        yield c


@pytest.fixture
def ties() -> Iterator[TestClient]:
    own = [_tied(n, ORG_A) for n in range(1, 9)]
    with _client(own + [_tied(n, ORG_B) for n in range(11, 14)], limit=3) as c:
        yield c


def _walk(client: TestClient) -> list[list[str]]:
    pages: list[list[str]] = []
    cursor: str | None = None
    for _ in range(20):
        params = {} if cursor is None else {"cursor": cursor}
        resp = client.get("/api/v1/ai/analyses", params=params, headers=_headers())
        assert resp.status_code == 200
        body = resp.json()
        pages.append([i["analysis_id"] for i in body["items"]])
        cursor = body["nextCursor"]
        if cursor is None:
            return pages
    raise AssertionError("pagination did not terminate")


def test_pages_are_complete_disjoint_and_newest_first(many: TestClient) -> None:
    pages = _walk(many)
    flat = [i for page in pages for i in page]
    assert [len(p) for p in pages] == [3, 3, 3, 1]
    assert len(flat) == len(set(flat)) == 10
    assert flat == [_record(n, ORG_A).analysis_id for n in range(10, 0, -1)]


def test_pagination_with_identical_timestamps_loses_and_repeats_nothing(ties: TestClient) -> None:
    flat = [i for page in _walk(ties) for i in page]
    assert len(flat) == len(set(flat)) == 8
    assert set(flat) == {_record(n, ORG_A).analysis_id for n in range(1, 9)}
    assert flat == sorted(flat, reverse=True)


def test_walk_is_repeatable(many: TestClient) -> None:
    assert _walk(many) == _walk(many)


def test_exact_multiple_of_page_size_ends_with_null_cursor() -> None:
    with _client([_record(n, ORG_A) for n in range(1, 7)], limit=3) as client:
        pages = _walk(client)
    assert [len(p) for p in pages] == [3, 3]


def test_list_never_contains_another_organization(many: TestClient) -> None:
    body = many.get("/api/v1/ai/analyses", params={"limit": 50}, headers=_headers()).json()
    assert {i["organization_id"] for i in body["items"]} == {ORG_A}
    assert len(body["items"]) == 10


def test_foreign_and_missing_get_are_indistinguishable(many: TestClient) -> None:
    foreign = many.get(f"/api/v1/ai/analyses/{_record(11, ORG_B).analysis_id}", headers=_headers())
    missing = many.get(
        "/api/v1/ai/analyses/00000000-0000-4000-8000-0000000000ff", headers=_headers()
    )
    assert foreign.status_code == missing.status_code == 404
    assert foreign.json()["error"]["code"] == missing.json()["error"]["code"] == "NOT_FOUND"
    assert foreign.json()["error"]["message"] == missing.json()["error"]["message"]
    assert _record(11, ORG_B).analysis_id not in foreign.text


def test_cursor_from_another_organization_leaks_nothing(many: TestClient) -> None:
    other = many.get("/api/v1/ai/analyses", params={"limit": 2}, headers=_headers()).json()
    # Replaying org A's cursor as org B must only ever return org B rows.
    headers_b = {
        **_headers(),
        "x-pl-membership": _headers()["x-pl-membership"].replace(ORG_A, ORG_B),
    }
    resp = many.get(
        "/api/v1/ai/analyses", params={"cursor": other["nextCursor"]}, headers=headers_b
    )
    assert resp.status_code == 200
    assert {i["organization_id"] for i in resp.json()["items"]} <= {ORG_B}


def test_platform_admin_is_403_on_list_and_get(many: TestClient) -> None:
    admin = _headers("PLATFORM_ADMIN")
    assert many.get("/api/v1/ai/analyses", headers=admin).status_code == 403
    url = f"/api/v1/ai/analyses/{_record(11, ORG_B).analysis_id}"
    resp = many.get(url, headers=admin)
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "FORBIDDEN"


def test_response_keys_have_no_forbidden_field(many: TestClient) -> None:
    record = _record(1, ORG_A).model_copy(
        update={
            "confirmation": Confirmation(
                decision="accepted", confirmed_by_user_id=USER, confirmed_at=T0
            )
        }
    )
    with _client([record]) as client:
        listing = client.get("/api/v1/ai/analyses", headers=_headers()).json()
        url = f"/api/v1/ai/analyses/{record.analysis_id}"
        single = client.get(url, headers=_headers()).json()
    for body in (listing, single):
        assert [k for k in _keys(body) if FORBIDDEN.search(k)] == []
    assert single["confirmation"]["confirmed_by_user_id"] == USER


def test_every_history_response_is_no_store(many: TestClient) -> None:
    for url in (
        "/api/v1/ai/analyses",
        f"/api/v1/ai/analyses/{_record(1, ORG_A).analysis_id}",
    ):
        assert many.get(url, headers=_headers()).headers["cache-control"] == "no-store"
