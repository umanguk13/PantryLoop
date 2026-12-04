"""/health, /ready, /metrics."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from app.observability.metrics import METRICS_CONTENT_TYPE
from app.schemas.operations import ErrorEnvelope, HealthResponse, ReadyResponse
from app.services.readiness import evaluate_readiness

router = APIRouter(tags=["operations"])

_ERROR = {"model": ErrorEnvelope}


@router.get(
    "/health",
    operation_id="getHealth",
    summary="Liveness probe",
    response_model=HealthResponse,
    responses={"default": _ERROR},
)
async def get_health(request: Request) -> HealthResponse:
    return HealthResponse(status="ok", service=request.app.state.settings.service_name)


@router.get(
    "/ready",
    operation_id="getReady",
    summary="Readiness probe",
    response_model=ReadyResponse,
    responses={503: {"model": ReadyResponse}, "default": _ERROR},
)
async def get_ready(request: Request) -> JSONResponse:
    state = request.app.state
    result = await evaluate_readiness(state.readiness_checks, shutting_down=state.shutting_down)
    body = ReadyResponse(
        status=result.status, service=state.settings.service_name, checks=result.checks
    )
    return JSONResponse(body.model_dump(), status_code=503 if result.status == "fail" else 200)


@router.get(
    "/metrics",
    operation_id="getMetrics",
    summary="Prometheus metrics",
    response_class=Response,
    responses={200: {"content": {"text/plain": {"schema": {"type": "string"}}}}, "default": _ERROR},
)
async def get_metrics(request: Request) -> Response:
    state = request.app.state
    if not state.settings.metrics_enabled:
        return Response(status_code=404)
    return Response(content=state.metrics.render(), media_type=METRICS_CONTENT_TYPE)
