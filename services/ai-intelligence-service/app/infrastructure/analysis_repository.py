"""Append-only repository for AiAnalysisRecord and Confirmation (FR-070 to FR-075, SEC-003).

Never issues UPDATE or DELETE (FR-071). Every read and the confirmation write take a
mandatory `organization_id`, so another organization's analysis id is simply not found.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb
from pydantic import TypeAdapter

from app.infrastructure.db import ConnectionProvider
from app.schemas.analysis import (
    AiAnalysisRecord,
    Confirmation,
    ModelMetadata,
    UsageMetadata,
)
from app.schemas.suggestion import (
    DescriptionSuggestion,
    ListingSuggestion,
    StructuredListingSuggestion,
)


class ConfirmationAlreadyRecorded(Exception):  # noqa: N818 - domain signal, not an error class name
    """The analysis already has a confirmation (maps to CONFIRMATION_ALREADY_RECORDED)."""


_SUGGESTION = TypeAdapter(ListingSuggestion | DescriptionSuggestion | StructuredListingSuggestion)

INSERT_RECORD_SQL = """
INSERT INTO ai.ai_analysis_record (
    analysis_id, organization_id, requested_by_user_id, operation, image_reference_id,
    provider_name, model_identifier, model_version, usage_metadata, outcome,
    suggestion_payload, confidence, uncertainty, idempotency_key, correlation_id, created_at
) VALUES (
    %s::uuid, %s::uuid, %s::uuid, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s
)
"""

SELECT_COLUMNS = """
    r.analysis_id, r.organization_id, r.requested_by_user_id, r.operation,
    r.image_reference_id, r.provider_name, r.model_identifier, r.model_version,
    r.usage_metadata, r.outcome, r.suggestion_payload, r.confidence, r.uncertainty,
    r.created_at,
    c.decision, c.edited_fields, c.confirmed_by_user_id, c.confirmed_at
"""
FROM_JOIN = """
FROM ai.ai_analysis_record r
LEFT JOIN ai.analysis_confirmation c ON c.analysis_id = r.analysis_id
"""

GET_SQL = f"SELECT {SELECT_COLUMNS} {FROM_JOIN} WHERE r.organization_id = %s::uuid AND r.analysis_id = %s::uuid"  # noqa: E501

LIST_SQL = f"""SELECT {SELECT_COLUMNS} {FROM_JOIN}
WHERE r.organization_id = %s::uuid
  AND (%s::timestamptz IS NULL OR (r.created_at, r.analysis_id) < (%s::timestamptz, %s::uuid))
ORDER BY r.created_at DESC, r.analysis_id DESC
LIMIT %s"""

# Tenant-scoped in one statement: no row is inserted unless the analysis belongs to the org.
CONFIRM_SQL = """
INSERT INTO ai.analysis_confirmation (
    analysis_id, decision, edited_fields, confirmed_by_user_id, confirmed_at
)
SELECT r.analysis_id, %s, %s::text[], %s::uuid, %s::timestamptz
FROM ai.ai_analysis_record r
WHERE r.organization_id = %s::uuid AND r.analysis_id = %s::uuid
RETURNING analysis_id
"""


def _json(model: UsageMetadata | None) -> Jsonb | None:
    return None if model is None else Jsonb(model.model_dump(mode="json"))


def row_to_record(row: tuple[Any, ...]) -> AiAnalysisRecord:
    (
        analysis_id, organization_id, user_id, operation, image_reference_id,
        provider_name, model_identifier, model_version, usage, outcome, payload,
        confidence, uncertainty, created_at,
        decision, edited_fields, confirmed_by, confirmed_at,
    ) = row  # fmt: skip
    confirmation = (
        None
        if decision is None
        else Confirmation(
            decision=decision,
            edited_fields=tuple(edited_fields),
            confirmed_by_user_id=str(confirmed_by),
            confirmed_at=confirmed_at,
        )
    )
    return AiAnalysisRecord(
        analysis_id=str(analysis_id),
        organization_id=str(organization_id),
        requested_by_user_id=str(user_id),
        operation=operation,
        image_reference_id=image_reference_id,
        model_metadata=ModelMetadata(
            provider=provider_name, model=model_identifier, model_version=model_version
        ),
        usage_metadata=None if usage is None else UsageMetadata.model_validate(usage),
        outcome=outcome,
        suggestion=None if payload is None else _SUGGESTION.validate_python(payload),
        confidence=confidence,
        uncertainty=uncertainty,
        created_at=created_at,
        confirmation=confirmation,
    )


class AnalysisRepository:
    def __init__(self, database: ConnectionProvider) -> None:
        self._db = database

    async def insert_record(
        self,
        record: AiAnalysisRecord,
        *,
        correlation_id: str,
        idempotency_key: str | None = None,
    ) -> None:
        """Append one record. `usage_metadata` stays NULL when absent, never fabricated.

        A repeated (organization, user, idempotency key) raises psycopg UniqueViolation.
        The idempotency store turns that into a replay.
        """
        params = (
            record.analysis_id,
            record.organization_id,
            record.requested_by_user_id,
            record.operation,
            record.image_reference_id,
            record.model_metadata.provider,
            record.model_metadata.model,
            record.model_metadata.model_version,
            _json(record.usage_metadata),
            record.outcome,
            None if record.suggestion is None else Jsonb(record.suggestion.model_dump(mode="json")),
            record.confidence,
            record.uncertainty,
            idempotency_key,
            correlation_id,
            record.created_at,
        )
        async with self._db.connection() as conn:
            await conn.execute(INSERT_RECORD_SQL, params)

    async def get(self, organization_id: str, analysis_id: str) -> AiAnalysisRecord | None:
        async with self._db.connection() as conn:
            cur = await conn.execute(GET_SQL, (organization_id, analysis_id))
            row = await cur.fetchone()
        return None if row is None else row_to_record(row)

    async def list_for_organization(
        self,
        organization_id: str,
        *,
        limit: int,
        after: tuple[datetime, str] | None = None,
    ) -> list[AiAnalysisRecord]:
        """Newest first. `after` is the (created_at, analysis_id) of the last item seen."""
        created_at, last_id = (None, None) if after is None else after
        params = (organization_id, created_at, created_at, last_id, limit)
        async with self._db.connection() as conn:
            cur = await conn.execute(LIST_SQL, params)
            rows = await cur.fetchall()
        return [row_to_record(r) for r in rows]

    async def insert_confirmation(
        self, organization_id: str, analysis_id: str, confirmation: Confirmation
    ) -> bool:
        """Record a confirmation. False means no such analysis for this organization.

        Raises ConfirmationAlreadyRecorded when one exists (primary key on analysis_id).
        """
        params = (
            confirmation.decision,
            list(confirmation.edited_fields),
            confirmation.confirmed_by_user_id,
            confirmation.confirmed_at,
            organization_id,
            analysis_id,
        )
        try:
            async with self._db.connection() as conn:
                cur = await conn.execute(CONFIRM_SQL, params)
                return await cur.fetchone() is not None
        except UniqueViolation as exc:
            raise ConfirmationAlreadyRecorded from exc
