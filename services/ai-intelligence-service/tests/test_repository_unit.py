"""Unit tests for the repository and idempotency store using a fake connection seam.

These assert SQL text and parameters only. Behavior against real PostgreSQL is covered
by the integration tests in task 8.4.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any

import pytest
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb
from pydantic import SecretStr

from app.infrastructure.analysis_repository import (
    AnalysisRepository,
    ConfirmationAlreadyRecorded,
)
from app.infrastructure.db import Connection, Database
from app.infrastructure.idempotency import IdempotencyStore
from app.schemas.analysis import AiAnalysisRecord, Confirmation, ModelMetadata, UsageMetadata
from app.schemas.suggestion import ListingSuggestion

ORG = "11111111-1111-1111-1111-111111111111"
OTHER_ORG = "22222222-2222-2222-2222-222222222222"
USER = "33333333-3333-3333-3333-333333333333"
AID = "44444444-4444-4444-4444-444444444444"
NOW = datetime(2026, 1, 1, tzinfo=UTC)


class FakeCursor:
    def __init__(self, rows: list[tuple[Any, ...]]) -> None:
        self._rows = rows

    async def fetchone(self) -> tuple[Any, ...] | None:
        return self._rows[0] if self._rows else None

    async def fetchall(self) -> list[tuple[Any, ...]]:
        return self._rows


class FakeConnection:
    def __init__(self, db: FakeDb) -> None:
        self._db = db

    async def execute(self, query: str, params: Sequence[object] | None = None) -> FakeCursor:
        self._db.calls.append((query, tuple(params or ())))
        if self._db.raise_on_execute is not None:
            exc, self._db.raise_on_execute = self._db.raise_on_execute, None
            raise exc
        return FakeCursor(self._db.rows.pop(0) if self._db.rows else [])


class FakeDb:
    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple[object, ...]]] = []
        self.rows: list[list[tuple[Any, ...]]] = []
        self.raise_on_execute: Exception | None = None
        self.transactions = 0

    @asynccontextmanager
    async def connection(self) -> AsyncIterator[Connection]:
        self.transactions += 1
        yield FakeConnection(self)


def _record(*, usage: UsageMetadata | None = None) -> AiAnalysisRecord:
    return AiAnalysisRecord(
        analysis_id=AID,
        organization_id=ORG,
        requested_by_user_id=USER,
        operation="NAME_CATEGORY_SUGGESTION",
        model_metadata=ModelMetadata(provider="stub", model="stub-1", model_version="1"),
        usage_metadata=usage,
        outcome="suggested",
        suggestion=ListingSuggestion(
            items=[], overall_confidence=0.5, uncertainty="none", provider="stub"
        ),
        confidence=0.5,
        uncertainty="none",
        created_at=NOW,
    )


def _row(record: AiAnalysisRecord, *, confirmed: bool = False) -> tuple[Any, ...]:
    usage = None if record.usage_metadata is None else record.usage_metadata.model_dump()
    payload = None if record.suggestion is None else record.suggestion.model_dump(mode="json")
    return (
        record.analysis_id, record.organization_id, record.requested_by_user_id,
        record.operation, None, "stub", "stub-1", "1", usage, record.outcome, payload,
        record.confidence, record.uncertainty, NOW,
        "accepted" if confirmed else None, [] if confirmed else None,
        USER if confirmed else None, NOW if confirmed else None,
    )  # fmt: skip


def _assert_append_only(db: FakeDb) -> None:
    for query, _ in db.calls:
        upper = query.upper()
        assert "UPDATE" not in upper
        assert "DELETE" not in upper


async def test_insert_record_params_and_null_usage() -> None:
    db = FakeDb()
    await AnalysisRepository(db).insert_record(_record(), correlation_id="c1", idempotency_key="k")
    query, params = db.calls[0]
    assert query.lstrip().startswith("INSERT INTO ai.ai_analysis_record")
    assert params[8] is None  # usage_metadata absent stays NULL, never fabricated
    assert isinstance(params[10], Jsonb)
    assert params[13:15] == ("k", "c1")
    _assert_append_only(db)


async def test_insert_record_passes_usage_when_present() -> None:
    db = FakeDb()
    usage = UsageMetadata(input_units=1, output_units=2, estimated_cost=0.1, cost_currency="INR")
    await AnalysisRepository(db).insert_record(_record(usage=usage), correlation_id="c1")
    assert isinstance(db.calls[0][1][8], Jsonb)
    assert db.calls[0][1][13] is None  # no idempotency key


async def test_get_is_scoped_by_organization_and_not_found_for_other_org() -> None:
    db = FakeDb()
    repo = AnalysisRepository(db)
    db.rows = [[_row(_record())], []]
    found = await repo.get(ORG, AID)
    missing = await repo.get(OTHER_ORG, AID)
    assert found is not None and found.analysis_id == AID and found.confirmation is None
    assert missing is None
    assert "r.organization_id = %s::uuid" in db.calls[0][0]
    assert db.calls[0][1] == (ORG, AID)
    assert db.calls[1][1] == (OTHER_ORG, AID)
    _assert_append_only(db)


async def test_get_maps_confirmation() -> None:
    db = FakeDb()
    db.rows = [[_row(_record(), confirmed=True)]]
    found = await AnalysisRepository(db).get(ORG, AID)
    assert found is not None and found.confirmation is not None
    assert found.confirmation.decision == "accepted"


async def test_list_is_org_scoped_and_read_only() -> None:
    db = FakeDb()
    db.rows = [[_row(_record())]]
    result = await AnalysisRepository(db).list_for_organization(ORG, limit=10)
    assert len(result) == 1
    assert db.calls[0][1] == (ORG, None, None, None, 10)
    _assert_append_only(db)


async def test_confirmation_is_tenant_scoped_insert() -> None:
    db = FakeDb()
    db.rows = [[(AID,)], []]
    repo = AnalysisRepository(db)
    conf = Confirmation(decision="rejected", confirmed_by_user_id=USER, confirmed_at=NOW)
    assert await repo.insert_confirmation(ORG, AID, conf) is True
    assert await repo.insert_confirmation(OTHER_ORG, AID, conf) is False
    query, params = db.calls[0]
    assert query.lstrip().startswith("INSERT INTO ai.analysis_confirmation")
    assert "r.organization_id = %s::uuid" in query
    assert params[-2:] == (ORG, AID)
    _assert_append_only(db)


async def test_second_confirmation_raises_already_recorded() -> None:
    db = FakeDb()
    db.raise_on_execute = UniqueViolation()
    conf = Confirmation(decision="accepted", confirmed_by_user_id=USER, confirmed_at=NOW)
    with pytest.raises(ConfirmationAlreadyRecorded):
        await AnalysisRepository(db).insert_confirmation(ORG, AID, conf)


async def test_idempotency_first_insert_is_not_a_replay() -> None:
    db = FakeDb()
    store = IdempotencyStore(db, AnalysisRepository(db))
    outcome = await store.insert_or_replay(_record(), idempotency_key="k", correlation_id="c")
    assert outcome.replayed is False
    assert len(db.calls) == 1


async def test_idempotency_unique_violation_returns_stored_record() -> None:
    db = FakeDb()
    db.raise_on_execute = UniqueViolation()
    db.rows = [[_row(_record())]]
    store = IdempotencyStore(db, AnalysisRepository(db))
    outcome = await store.insert_or_replay(_record(), idempotency_key="k", correlation_id="c")
    assert outcome.replayed is True
    assert db.calls[1][1] == (ORG, USER, "k")  # lookup scoped by org, user and key
    assert db.transactions == 2  # lookup runs in a fresh transaction
    _assert_append_only(db)


async def test_idempotency_lookup_miss() -> None:
    db = FakeDb()
    store = IdempotencyStore(db, AnalysisRepository(db))
    assert await store.lookup(ORG, USER, "nope") is None


def test_database_repr_never_contains_dsn() -> None:
    database = Database(SecretStr("postgresql://ai_rt:s3cret@host/db"))
    assert "s3cret" not in repr(database)
    assert "s3cret" not in str(database)


async def test_database_requires_open() -> None:
    database = Database(SecretStr("postgresql://ai_rt:x@host/db"))
    with pytest.raises(RuntimeError):
        async with database.connection():
            pass
