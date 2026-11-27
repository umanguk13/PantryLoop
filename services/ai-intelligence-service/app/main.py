"""Application factory."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.operations import router as operations_router
from app.core.config import Settings
from app.core.errors import register_error_handlers
from app.core.middleware import RequestContextMiddleware
from app.observability.logging import get_logger
from app.observability.metrics import Metrics
from app.providers.base import AiProvider
from app.providers.factory import create_provider
from app.services.readiness import ReadinessCheck


def create_app(settings: Settings | None = None, provider: AiProvider | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    provider = provider or create_provider(settings)
    logger = get_logger(settings.service_name, settings.log_level)
    metrics = Metrics(settings.service_name)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        logger.info("service starting", extra={"event": "startup"})
        yield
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
    app.state.shutting_down = False
    app.state.readiness_checks = [
        ReadinessCheck(name=f"provider-{provider.name}", check=provider.is_ready, critical=False)
    ]
    register_error_handlers(app)
    app.include_router(operations_router)
    app.add_middleware(RequestContextMiddleware, logger=logger, metrics=metrics)
    return app
