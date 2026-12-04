"""Idempotency store integration tests against real PostgreSQL as ai_rt (AC-010, AC-012)."""

from __future__ import annotations

import asyncio
import uuid

import psycopg
import pytest

from app.infrastructure.analysis_repository import AnalysisRepository
from app.infrastructure.db import Database
from app.infrastructure.idempotency import IdempotencyStore
from tests.integration.test_repository import listing, make_record

pytestmark = pytest.mark.integration


def _row_count(conn: psycopg.Connection[tuple[object, ...]], org: str, key: str) -> int:
    row = conn.execute(
        "SELECT count(*) FROM ai.ai_analysis_record "
        "WHERE organization_id = %s AND idempotency_key = %s",
        (org, key),
    ).fetchone()
    assert row is not None
    count = row[0]
    assert isinstance(count, int)
    return count


async def test_replay_returns_stored_record_and_writes_no_second_row(
    database: Database,
    org_ids: list[str],
    mig_conn: psycopg.Connection[tuple[object, ...]],
) -> None:
    org = str(uuid.uuid4())
    org_ids.append(org)
    store = IdempotencyStore(database, AnalysisRepository(database))
    first = make_record(org, suggestion=listing())
    # Same organization, user and key, but a different analysis_id (a retried request).
    retry = make_record(org, suggestion=None, outcome="uncertain").model_copy(
        update={"requested_by_user_id": first.requested_by_user_id}
    )

    assert await store.lookup(org, first.requested_by_user_id, "key-1") is None
    created = await store.insert_or_replay(first, idempotency_key="key-1", correlation_id="c-1")
    replayed = await store.insert_or_replay(retry, idempotency_key="key-1", correlation_id="c-2")

    assert created.replayed is False
    assert replayed.replayed is True
    assert replayed.record == first
    assert replayed.record.analysis_id == first.analysis_id
    assert await store.lookup(org, first.requested_by_user_id, "key-1") == first
    assert _row_count(mig_conn, org, "key-1") == 1


async def test_same_key_for_another_user_or_org_is_not_a_replay(
    database: Database, org_ids: list[str]
) -> None:
    org, other_org = str(uuid.uuid4()), str(uuid.uuid4())
    org_ids.extend([org, other_org])
    store = IdempotencyStore(database, AnalysisRepository(database))
    a = make_record(org, suggestion=listing())
    b = make_record(org, suggestion=listing())  # different user
    c = make_record(other_org, suggestion=listing())

    outcomes = [
        await store.insert_or_replay(r, idempotency_key="shared", correlation_id="c")
        for r in (a, b, c)
    ]

    assert [o.replayed for o in outcomes] == [False, False, False]
    assert await store.lookup(other_org, a.requested_by_user_id, "shared") is None


async def test_eight_concurrent_same_key_inserts_yield_one_record(
    database: Database,
    org_ids: list[str],
    mig_conn: psycopg.Connection[tuple[object, ...]],
) -> None:
    org = str(uuid.uuid4())
    user = str(uuid.uuid4())
    org_ids.append(org)
    store = IdempotencyStore(database, AnalysisRepository(database))
    records = [
        make_record(org, suggestion=listing()).model_copy(update={"requested_by_user_id": user})
        for _ in range(8)
    ]

    outcomes = await asyncio.gather(
        *(
            store.insert_or_replay(r, idempotency_key="race", correlation_id="c-race")
            for r in records
        )
    )

    winners = [o for o in outcomes if not o.replayed]
    assert len(winners) == 1
    assert {o.record.analysis_id for o in outcomes} == {winners[0].record.analysis_id}
    assert _row_count(mig_conn, org, "race") == 1
