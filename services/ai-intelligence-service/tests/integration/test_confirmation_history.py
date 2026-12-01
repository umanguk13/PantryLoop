"""Confirmation and history over HTTP against PostgreSQL as ai_rt (task 11.3).

Covers FR-070 to FR-075, AC-010 to AC-012. The ASGI app runs in the test's event loop, so the
real connection pool is shared and the concurrent requests are truly concurrent.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import psycopg
import pytest
from fastapi import FastAPI

from app.core.auth import InMemoryAuthVerifier
from app.core.config import AiPolicyConfig, Settings
from app.infrastructure.analysis_repository import AnalysisRepository
from app.infrastructure.db import Database
from app.main import create_app
from app.schemas.analysis import AiAnalysisRecord, ModelMetadata
from app.services.confirmation import ConfirmationService

pytestmark = pytest.mark.integration

BASE = "/api/v1/ai/analyses"
T0 = datetime(2026, 3, 1, tzinfo=UTC)


def _headers(org: str, user: str, role: str = "DONOR_ADMIN") -> dict[str, str]:
    return {
        "Authorization": f"Bearer tok-{user}",
        "x-pl-membership": json.dumps({"organizationId": org, "role": role, "status": "ACTIVE"}),
    }


def _app(database: Database, users: list[str]) -> FastAPI:
    settings = Settings(policy=AiPolicyConfig(history_default_limit=3, history_max_limit=10))
    app = create_app(settings)
    verifier = InMemoryAuthVerifier()
    for user in users:
        verifier.add_token(f"tok-{user}", user)
    app.state.auth_verifier = verifier
    repository = AnalysisRepository(database)
    app.state.analysis_repository = repository
    app.state.confirmation_service = ConfirmationService(repository)
    return app


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def _seed(
    repository: AnalysisRepository, org: str, user: str, *, at: datetime
) -> AiAnalysisRecord:
    record = AiAnalysisRecord(
        analysis_id=str(uuid.uuid4()),
        organization_id=org,
        requested_by_user_id=user,
        operation="NAME_CATEGORY_SUGGESTION",
        model_metadata=ModelMetadata(provider="stub", model="stub", model_version="1"),
        outcome="uncertain",
        confidence=0.0,
        uncertainty="unknown_item",
        created_at=at,
    )
    await repository.insert_record(record, correlation_id="c")
    return record


def _confirmation_rows(
    conn: psycopg.Connection[tuple[object, ...]], analysis_id: str
) -> list[tuple[object, ...]]:
    return conn.execute(
        "SELECT decision, confirmed_by_user_id::text, confirmed_at "
        "FROM ai.analysis_confirmation WHERE analysis_id = %s::uuid",
        (analysis_id,),
    ).fetchall()


async def test_eight_concurrent_confirmations_record_exactly_one(
    database: Database, org_ids: list[str], mig_conn: psycopg.Connection[tuple[object, ...]]
) -> None:
    org, user = str(uuid.uuid4()), str(uuid.uuid4())
    org_ids.append(org)
    app = _app(database, [user])
    record = await _seed(AnalysisRepository(database), org, user, at=T0)
    url = f"{BASE}/{record.analysis_id}/confirmation"
    async with _client(app) as client:
        responses = await asyncio.gather(
            *(
                client.post(url, json={"decision": "accepted"}, headers=_headers(org, user))
                for _ in range(8)
            )
        )
    codes = sorted(r.status_code for r in responses)
    assert codes == [201] + [409] * 7
    for r in responses:
        if r.status_code == 409:
            assert r.json()["error"]["code"] == "CONFIRMATION_ALREADY_RECORDED"
    rows = _confirmation_rows(mig_conn, record.analysis_id)
    assert len(rows) == 1
    assert rows[0][1] == user


async def test_concurrent_conflicting_decisions_keep_the_winner_only(
    database: Database, org_ids: list[str], mig_conn: psycopg.Connection[tuple[object, ...]]
) -> None:
    org, user = str(uuid.uuid4()), str(uuid.uuid4())
    org_ids.append(org)
    app = _app(database, [user])
    record = await _seed(AnalysisRepository(database), org, user, at=T0)
    url = f"{BASE}/{record.analysis_id}/confirmation"
    decisions = ["accepted", "rejected"] * 4
    async with _client(app) as client:
        responses = await asyncio.gather(
            *(
                client.post(url, json={"decision": d}, headers=_headers(org, user))
                for d in decisions
            )
        )
    winners = [r for r in responses if r.status_code == 201]
    assert len(winners) == 1
    assert sorted(r.status_code for r in responses).count(409) == 7
    rows = _confirmation_rows(mig_conn, record.analysis_id)
    assert [r[0] for r in rows] == [winners[0].json()["decision"]]


async def test_identity_and_time_are_server_set(
    database: Database, org_ids: list[str], mig_conn: psycopg.Connection[tuple[object, ...]]
) -> None:
    org, user = str(uuid.uuid4()), str(uuid.uuid4())
    org_ids.append(org)
    app = _app(database, [user])
    record = await _seed(AnalysisRepository(database), org, user, at=T0)
    url = f"{BASE}/{record.analysis_id}/confirmation"
    forged = {"decision": "accepted", "confirmed_by_user_id": str(uuid.uuid4())}
    before = datetime.now(UTC)
    async with _client(app) as client:
        rejected = await client.post(url, json=forged, headers=_headers(org, user))
        assert rejected.status_code == 422
        assert _confirmation_rows(mig_conn, record.analysis_id) == []
        ok = await client.post(
            url + "?confirmed_at=2001-01-01T00:00:00Z",
            json={"decision": "accepted"},
            headers=_headers(org, user),
        )
    after = datetime.now(UTC)
    assert ok.status_code == 201
    ((decision, who, when),) = _confirmation_rows(mig_conn, record.analysis_id)
    assert (decision, who) == ("accepted", user)
    assert isinstance(when, datetime) and before - timedelta(seconds=1) <= when <= after


async def test_cross_organization_confirm_is_404_and_does_not_consume(
    database: Database, org_ids: list[str], mig_conn: psycopg.Connection[tuple[object, ...]]
) -> None:
    org_a, org_b = str(uuid.uuid4()), str(uuid.uuid4())
    user_a, user_b = str(uuid.uuid4()), str(uuid.uuid4())
    org_ids.extend([org_a, org_b])
    app = _app(database, [user_a, user_b])
    record = await _seed(AnalysisRepository(database), org_a, user_a, at=T0)
    url = f"{BASE}/{record.analysis_id}/confirmation"
    missing = f"{BASE}/{uuid.uuid4()}/confirmation"
    async with _client(app) as client:
        foreign = await client.post(
            url, json={"decision": "accepted"}, headers=_headers(org_b, user_b)
        )
        absent = await client.post(
            missing, json={"decision": "accepted"}, headers=_headers(org_b, user_b)
        )
        assert foreign.status_code == absent.status_code == 404
        assert foreign.json()["error"]["code"] == absent.json()["error"]["code"] == "NOT_FOUND"
        assert foreign.json()["error"]["message"] == absent.json()["error"]["message"]
        assert _confirmation_rows(mig_conn, record.analysis_id) == []
        owner = await client.post(
            url, json={"decision": "accepted"}, headers=_headers(org_a, user_a)
        )
        # Another organization now sees the same 404, not a 409 that would reveal existence.
        again = await client.post(
            url, json={"decision": "accepted"}, headers=_headers(org_b, user_b)
        )
    assert owner.status_code == 201
    assert again.status_code == 404


async def test_cross_organization_history_is_hidden(database: Database, org_ids: list[str]) -> None:
    org_a, org_b = str(uuid.uuid4()), str(uuid.uuid4())
    user_a, user_b = str(uuid.uuid4()), str(uuid.uuid4())
    org_ids.extend([org_a, org_b])
    app = _app(database, [user_a, user_b])
    repository = AnalysisRepository(database)
    mine = await _seed(repository, org_a, user_a, at=T0)
    theirs = await _seed(repository, org_b, user_b, at=T0 + timedelta(minutes=1))
    async with _client(app) as client:
        listed = await client.get(BASE, headers=_headers(org_a, user_a))
        foreign = await client.get(f"{BASE}/{theirs.analysis_id}", headers=_headers(org_a, user_a))
        absent = await client.get(f"{BASE}/{uuid.uuid4()}", headers=_headers(org_a, user_a))
        own = await client.get(f"{BASE}/{mine.analysis_id}", headers=_headers(org_a, user_a))
    assert [i["analysis_id"] for i in listed.json()["items"]] == [mine.analysis_id]
    assert foreign.status_code == absent.status_code == 404
    assert foreign.json()["error"]["code"] == absent.json()["error"]["code"] == "NOT_FOUND"
    assert foreign.json()["error"]["message"] == absent.json()["error"]["message"]
    assert theirs.analysis_id not in foreign.text
    assert own.status_code == 200 and own.headers["cache-control"] == "no-store"


async def test_pagination_is_stable_and_complete_with_ties(
    database: Database, org_ids: list[str]
) -> None:
    org, user = str(uuid.uuid4()), str(uuid.uuid4())
    other = str(uuid.uuid4())
    org_ids.extend([org, other])
    app = _app(database, [user])
    repository = AnalysisRepository(database)
    expected: set[str] = set()
    # 8 records over 3 distinct timestamps: ties force the analysis_id tie-break.
    for n in range(8):
        record = await _seed(repository, org, user, at=T0 + timedelta(minutes=n // 3))
        expected.add(record.analysis_id)
    await _seed(repository, other, user, at=T0)

    async def walk() -> list[list[str]]:
        pages: list[list[str]] = []
        cursor: str | None = None
        async with _client(app) as client:
            for _ in range(10):
                params = {} if cursor is None else {"cursor": cursor}
                resp = await client.get(BASE, params=params, headers=_headers(org, user))
                assert resp.status_code == 200
                body = resp.json()
                pages.append([i["analysis_id"] for i in body["items"]])
                cursor = body["nextCursor"]
                if cursor is None:
                    return pages
        raise AssertionError("pagination did not terminate")

    first, second = await walk(), await walk()
    flat = [i for page in first for i in page]
    assert first == second
    assert [len(p) for p in first] == [3, 3, 2]
    assert len(flat) == len(set(flat)) == 8
    assert set(flat) == expected


async def test_history_shows_confirmation_and_no_forbidden_field(
    database: Database, org_ids: list[str]
) -> None:
    org, user = str(uuid.uuid4()), str(uuid.uuid4())
    org_ids.append(org)
    app = _app(database, [user])
    record = await _seed(AnalysisRepository(database), org, user, at=T0)
    async with _client(app) as client:
        await client.post(
            f"{BASE}/{record.analysis_id}/confirmation",
            json={"decision": "edited_then_accepted", "edited_fields": ["name"]},
            headers=_headers(org, user),
        )
        got = await client.get(f"{BASE}/{record.analysis_id}", headers=_headers(org, user))
    body = got.json()
    assert body["confirmation"]["decision"] == "edited_then_accepted"
    assert body["confirmation"]["edited_fields"] == ["name"]
    assert body["confirmation"]["confirmed_by_user_id"] == user
    lowered = got.text.lower()
    for word in ("image_bytes", "signed", "raw_error", "provider_error"):
        assert word not in lowered


async def test_platform_admin_is_403_and_nothing_is_recorded(
    database: Database, org_ids: list[str], mig_conn: psycopg.Connection[tuple[object, ...]]
) -> None:
    org, user = str(uuid.uuid4()), str(uuid.uuid4())
    org_ids.append(org)
    app = _app(database, [user])
    record = await _seed(AnalysisRepository(database), org, user, at=T0)
    admin = _headers(org, user, role="PLATFORM_ADMIN")
    async with _client(app) as client:
        read = await client.get(f"{BASE}/{record.analysis_id}", headers=admin)
        listed = await client.get(BASE, headers=admin)
        confirm = await client.post(
            f"{BASE}/{record.analysis_id}/confirmation",
            json={"decision": "accepted"},
            headers=admin,
        )
    assert read.status_code == listed.status_code == confirm.status_code == 403
    assert _confirmation_rows(mig_conn, record.analysis_id) == []
