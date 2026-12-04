"""Donor_Confirmation route (PL-005 task 11.1).

Documented in openapi.yaml (PL-005 task 14.1).
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.api.dependencies import CallerDep
from app.core.errors import AppError
from app.services.confirmation import ConfirmationRequest, ConfirmationService

router = APIRouter(prefix="/api/v1/ai", tags=["ai"])


def _service(request: Request) -> ConfirmationService:
    service: ConfirmationService | None = getattr(request.app.state, "confirmation_service", None)
    if service is None:
        raise AppError("SERVICE_UNAVAILABLE", "The service is temporarily unavailable.", 503)
    return service


@router.post(
    "/analyses/{analysis_id}/confirmation", status_code=201, operation_id="confirmAnalysis"
)
async def confirm_analysis(
    request: Request,
    analysis_id: str,
    body: ConfirmationRequest,
    caller: CallerDep,
) -> JSONResponse:
    try:
        uuid.UUID(analysis_id)
    except ValueError:
        # A malformed id cannot exist for any organization.
        raise AppError("NOT_FOUND", "The resource was not found.", 404) from None
    result = await _service(request).confirm(caller, analysis_id, body)
    request.app.state.logger.info(
        "analysis confirmed",
        extra={"operation": "CONFIRMATION", "outcome": result.decision, "analysis_id": analysis_id},
    )
    return JSONResponse(
        result.model_dump(mode="json"), status_code=201, headers={"Cache-Control": "no-store"}
    )
