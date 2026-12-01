"""Analysis_Operation routes under /api/v1/ai (PL-005 task 10.2).

Each route requires an authenticated donor caller (CallerDep) and an Idempotency-Key header.
The organization and user come only from the authenticated context. Every response carries
`Cache-Control: no-store` (SEC-006); error responses get it from the request middleware.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Header, Request
from fastapi.responses import JSONResponse

from app.api.dependencies import CallerDep
from app.core.correlation import get_correlation_id
from app.core.errors import AppError
from app.schemas.suggestion import (
    DescriptionRequest,
    ImageAnalysisRequest,
    NameCategoryRequest,
    SuggestionRequest,
)
from app.services.analysis_orchestrator import AnalysisOrchestrator, AnalysisResult

router = APIRouter(prefix="/api/v1/ai", tags=["ai"])

IdempotencyKeyHeader = Annotated[str | None, Header(alias="Idempotency-Key")]


def _orchestrator(request: Request) -> AnalysisOrchestrator:
    """Return the wired orchestrator, or the stable error explaining why there is none."""
    orchestrator: AnalysisOrchestrator | None = request.app.state.orchestrator
    if orchestrator is None:
        error: AppError = request.app.state.orchestrator_error
        raise error
    return orchestrator


def _respond(result: AnalysisResult) -> JSONResponse:
    return JSONResponse(
        result.response.model_dump(mode="json"),
        headers={"Cache-Control": "no-store"},
    )


@router.post("/analyze-food-image", operation_id="analyzeFoodImage")
async def analyze_food_image(
    request: Request,
    body: ImageAnalysisRequest,
    caller: CallerDep,
    idempotency_key: IdempotencyKeyHeader = None,
) -> JSONResponse:
    result = await _orchestrator(request).analyze_food_image(
        caller, body, idempotency_key=idempotency_key, correlation_id=get_correlation_id()
    )
    return _respond(result)


@router.post("/suggest-name-category", operation_id="suggestNameCategory")
async def suggest_name_category(
    request: Request,
    body: NameCategoryRequest,
    caller: CallerDep,
    idempotency_key: IdempotencyKeyHeader = None,
) -> JSONResponse:
    result = await _orchestrator(request).suggest_name_category(
        caller, body, idempotency_key=idempotency_key, correlation_id=get_correlation_id()
    )
    return _respond(result)


@router.post("/generate-description", operation_id="generateDescription")
async def generate_description(
    request: Request,
    body: DescriptionRequest,
    caller: CallerDep,
    idempotency_key: IdempotencyKeyHeader = None,
) -> JSONResponse:
    result = await _orchestrator(request).generate_description(
        caller, body, idempotency_key=idempotency_key, correlation_id=get_correlation_id()
    )
    return _respond(result)


@router.post("/suggest-listing", operation_id="suggestListing")
async def suggest_listing(
    request: Request,
    body: SuggestionRequest,
    caller: CallerDep,
    idempotency_key: IdempotencyKeyHeader = None,
) -> JSONResponse:
    result = await _orchestrator(request).suggest_listing(
        caller, body, idempotency_key=idempotency_key, correlation_id=get_correlation_id()
    )
    return _respond(result)
