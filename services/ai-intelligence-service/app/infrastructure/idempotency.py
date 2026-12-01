"""Idempotency store over unique index ai_analysis_record_idem_uq (API-006, API-007).

The key is scoped to (organization_id, requested_by_user_id, idempotency_key). A unique
violation on insert means a concurrent or earlier request won, so it is a replay: the
stored record is returned and no second row exists.
"""

from __future__ import annotations

from dataclasses import dataclass

from psycopg.errors import UniqueViolation

from app.infrastructure.analysis_repository import (
    FROM_JOIN,
    SELECT_COLUMNS,
    AnalysisRepository,
    row_to_record,
)
from app.infrastructure.db import ConnectionProvider
from app.schemas.analysis import AiAnalysisRecord

LOOKUP_SQL = f"""SELECT {SELECT_COLUMNS} {FROM_JOIN}
WHERE r.organization_id = %s::uuid AND r.requested_by_user_id = %s::uuid
  AND r.idempotency_key = %s"""


@dataclass(frozen=True)
class RecordOutcome:
    record: AiAnalysisRecord
    replayed: bool


class IdempotencyStore:
    def __init__(self, database: ConnectionProvider, repository: AnalysisRepository) -> None:
        self._db = database
        self._repository = repository

    async def lookup(
        self, organization_id: str, user_id: str, idempotency_key: str
    ) -> AiAnalysisRecord | None:
        async with self._db.connection() as conn:
            cur = await conn.execute(LOOKUP_SQL, (organization_id, user_id, idempotency_key))
            row = await cur.fetchone()
        return None if row is None else row_to_record(row)

    async def insert_or_replay(
        self, record: AiAnalysisRecord, *, idempotency_key: str, correlation_id: str
    ) -> RecordOutcome:
        """Insert the record, or return the stored one when the key was already used."""
        try:
            await self._repository.insert_record(
                record, correlation_id=correlation_id, idempotency_key=idempotency_key
            )
        except UniqueViolation:
            # The failed transaction was rolled back; read the winner in a fresh one.
            existing = await self.lookup(
                record.organization_id, record.requested_by_user_id, idempotency_key
            )
            if existing is None:
                raise
            return RecordOutcome(existing, replayed=True)
        return RecordOutcome(record, replayed=False)
