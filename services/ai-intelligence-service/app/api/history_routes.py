"""AiAnalysisRecord history reads under /api/v1/ai (PL-005 task 11.2, FR-074, FR-075, NFR-006).

Both routes are scoped to the caller's own organization, taken from the authenticated context
(CallerDep). Another organization's analysis id is NOT_FOUND, and its records never appear in
the list. Every response carries `Cache-Control: no-store` (SEC-006).

PLATFORM_ADMIN cross-organization reads are DEFERRED (Product Owner decision). Admins keep
getting 403 from CallerDep. The feature is pending the admin claim shape and the audit sink
for cross-organization reads.
"""

from __future__ import annotations

import base64
import binascii
import uuid
from datetime import datetime
from typing import Annotated, Protocol

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse

from app.api.dependencies import CallerDep
from app.core.errors import AppError
from app.schemas.analysis import AiAnalysisRecord

router = APIRouter(prefix="/api/v1/ai", tags=["ai"])

_NO_STORE = {"Cache-Control": "no-store"}


class HistoryReader(Protocol):
    """Read side of the analysis repository. Both methods are organization-scoped."""

    async def get(self, organization_id: str, analysis_id: str) -> AiAnalysisRecord | None: ...

    async def list_for_organization(
        self,
        organization_id: str,
        *,
        limit: int,
        after: tuple[datetime, str] | None = None,
    ) -> list[AiAnalysisRecord]: ...


def _not_found() -> AppError:
    return AppError("NOT_FOUND", "The resource was not found.", 404)


def _validation_failed() -> AppError:
    return AppError("VALIDATION_FAILED", "The request failed validation.", 422)


def _reader(request: Request) -> HistoryReader:
    reader: HistoryReader | None = getattr(request.app.state, "analysis_repository", None)
    if reader is None:
        raise AppError("SERVICE_UNAVAILABLE", "The service is temporarily unavailable.", 503)
    return reader


def _is_uuid(value: str) -> bool:
    try:
        uuid.UUID(value)
    except ValueError:
        return False
    return True


def encode_cursor(record: AiAnalysisRecord) -> str:
    raw = f"{record.created_at.isoformat()}|{record.analysis_id}"
    return base64.urlsafe_b64encode(raw.encode("utf-8")).decode("ascii")


def decode_cursor(cursor: str) -> tuple[datetime, str]:
    """Decode an opaque cursor. Any malformed value is VALIDATION_FAILED, never echoed."""
    try:
        raw = base64.urlsafe_b64decode(cursor.encode("ascii")).decode("utf-8")
        stamp, analysis_id = raw.split("|")
        created_at = datetime.fromisoformat(stamp)
    except (ValueError, UnicodeError, binascii.Error):
        raise _validation_failed() from None
    if created_at.tzinfo is None or not _is_uuid(analysis_id):
        raise _validation_failed()
    return created_at, analysis_id


def _page_size(request: Request, requested: int | None) -> int:
    policy = request.app.state.settings.policy
    wanted = policy.history_default_limit if requested is None else requested
    return int(min(wanted, policy.history_max_limit))


@router.get("/analyses", operation_id="listAnalyses")
async def list_analyses(
    request: Request,
    caller: CallerDep,
    limit: Annotated[int | None, Query(ge=1)] = None,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
) -> JSONResponse:
    reader = _reader(request)
    size = _page_size(request, limit)
    after = None if cursor is None else decode_cursor(cursor)
    rows = await reader.list_for_organization(caller.organization_id, limit=size + 1, after=after)
    page = rows[:size]
    next_cursor = encode_cursor(page[-1]) if len(rows) > size else None
    body = {"items": [r.model_dump(mode="json") for r in page], "nextCursor": next_cursor}
    request.app.state.logger.info(
        "history listed", extra={"operation": "HISTORY_LIST", "outcome": "success"}
    )
    return JSONResponse(body, headers=_NO_STORE)


@router.get("/analyses/{analysis_id}", operation_id="getAnalysis")
async def get_analysis(request: Request, analysis_id: str, caller: CallerDep) -> JSONResponse:
    reader = _reader(request)
    if not _is_uuid(analysis_id):
        raise _not_found()
    record = await reader.get(caller.organization_id, analysis_id)
    if record is None:
        raise _not_found()
    request.app.state.logger.info(
        "history read",
        extra={"operation": "HISTORY_GET", "outcome": "success", "analysis_id": analysis_id},
    )
    return JSONResponse(record.model_dump(mode="json"), headers=_NO_STORE)
