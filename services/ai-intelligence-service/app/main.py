"""Application factory."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.analysis_routes import router as analysis_router
from app.api.confirmation_routes import router as confirmation_router
from app.api.history_routes import router as history_router
from app.api.operations import router as operations_router
from app.core.auth import create_auth_verifier
from app.core.config import Settings
from app.core.errors import AppError, policy_not_configured, register_error_handlers
from app.core.middleware import RequestContextMiddleware
from app.infrastructure.analysis_repository import AnalysisRepository
from app.infrastructure.db import Database
from app.infrastructure.idempotency import IdempotencyStore
from app.observability.logging import get_logger
from app.observability.metrics import Metrics
from app.providers.base import AiProvider
from app.providers.chain import BackoffPolicy
from app.providers.factory import create_provider
from app.services.analysis_orchestrator import AnalysisOrchestrator
from app.services.confirmation import ConfirmationService
from app.services.image_reference import InMemoryImageReferenceValidator
from app.services.quota import InMemoryQuotaGate
from app.services.readiness import ReadinessCheck


def _store_unavailable() -> AppError:
    return AppError("SERVICE_UNAVAILABLE", "The service is temporarily unavailable.", 503)


def _build_orchestrator(
    settings: Settings, database: Database | None, logger: logging.Logger
) -> tuple[AnalysisOrchestrator | None, AppError | None]:
    """Wire the orchestrator, or return the stable error every analysis route will give.

    The database comes first. An unset backoff policy (OD-04) is POLICY_NOT_CONFIGURED.
    """
    if database is None:
        return None, _store_unavailable()
    backoff = settings.policy.provider_backoff
    if backoff is None:
        return None, policy_not_configured()
    orchestrator = AnalysisOrchestrator(
        settings=settings,
        quota=InMemoryQuotaGate(settings.policy.quota_policies or {}),
        idempotency=IdempotencyStore(database, AnalysisRepository(database)),
        # Placeholder until the Donation service issues real image references.
        image_references=InMemoryImageReferenceValidator(),
        backoff=BackoffPolicy(
            base_delay_ms=backoff.base_delay_ms,
            factor=backoff.factor,
            max_delay_ms=backoff.max_delay_ms,
        ),
        logger=logger,
    )
    return orchestrator, None


def create_app(settings: Settings | None = None, provider: AiProvider | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    provider = provider or create_provider(settings)
    logger = get_logger(settings.service_name, settings.log_level)
    database = Database(settings.database_url) if settings.database_url is not None else None
    metrics = Metrics(settings.service_name)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        logger.info("service starting", extra={"event": "startup"})
        if database is not None:
            await database.open()
        yield
        if database is not None:
            await database.close()
        app.state.shutting_down = True
        logger.info("service stopping", extra={"event": "shutdown"})

    # The OpenAPI file in the service root is the contract. FastAPI's own docs routes are off,
    # so every undocumented path returns the safe 404 envelope.
    app = FastAPI(
        title="PantryLoop AI Intelligence Service",
        version="0.1.0",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.metrics = metrics
    app.state.provider = provider
    app.state.logger = logger
    app.state.auth_verifier = create_auth_verifier(settings)
    app.state.orchestrator, app.state.orchestrator_error = _build_orchestrator(
        settings, database, logger
    )
    app.state.confirmation_service = (
        None if database is None else ConfirmationService(AnalysisRepository(database))
    )
    app.state.analysis_repository = None if database is None else AnalysisRepository(database)
    app.state.shutting_down = False
    readiness_checks = [
        ReadinessCheck(name=f"provider-{provider.name}", check=provider.is_ready, critical=False)
    ]
    if database is not None:
        # Critical: without the database even a failure record cannot be written.
        readiness_checks.append(
            ReadinessCheck(name="database", check=database.is_ready, critical=True)
        )
    app.state.readiness_checks = readiness_checks
    register_error_handlers(app)
    app.include_router(operations_router)
    app.include_router(analysis_router)
    app.include_router(history_router)
    app.include_router(confirmation_router)
    app.add_middleware(RequestContextMiddleware, logger=logger, metrics=metrics)
    return app
