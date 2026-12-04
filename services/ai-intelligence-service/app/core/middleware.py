"""Correlation ID, request logging, request metrics, last-resort 500 handling."""

from __future__ import annotations

import json
import logging
import time

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.correlation import (
    CORRELATION_HEADER,
    resolve_correlation_id,
    set_correlation_id,
)
from app.core.errors import error_body
from app.observability.metrics import Metrics

_UNMATCHED = "unmatched"
NO_STORE_PREFIX = "/api/v1/ai/"


class RequestContextMiddleware:
    """Pure ASGI middleware so the correlation ID is also present on unhandled failures."""

    def __init__(self, app: ASGIApp, logger: logging.Logger, metrics: Metrics) -> None:
        self.app = app
        self._logger = logger
        self._metrics = metrics

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        correlation_id = resolve_correlation_id(Headers(scope=scope).get(CORRELATION_HEADER))
        set_correlation_id(correlation_id)
        started = time.perf_counter()
        status = 500
        response_started = False

        async def send_wrapper(message: Message) -> None:
            nonlocal status, response_started
            if message["type"] == "http.response.start":
                status = message["status"]
                response_started = True
                headers = MutableHeaders(scope=message)
                headers[CORRELATION_HEADER] = correlation_id
                if scope["path"].startswith(NO_STORE_PREFIX):
                    headers["cache-control"] = "no-store"  # SEC-006: every AI response
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception:
            self._logger.exception("unhandled error", extra={"error_code": "INTERNAL_ERROR"})
            if not response_started:
                body = json.dumps(
                    error_body("INTERNAL_ERROR", "An unexpected error occurred.")
                ).encode()
                await send_wrapper(
                    {
                        "type": "http.response.start",
                        "status": 500,
                        "headers": [
                            (b"content-type", b"application/json"),
                            (b"content-length", str(len(body)).encode()),
                        ],
                    }
                )
                await send_wrapper({"type": "http.response.body", "body": body})
        finally:
            elapsed = time.perf_counter() - started
            route_obj = scope.get("route")
            route = getattr(route_obj, "path", None) or _UNMATCHED
            method = scope["method"]
            self._metrics.observe(method, route, status, elapsed)
            self._logger.info(
                "request completed",
                extra={
                    "method": method,
                    "route": route,
                    "status": status,
                    "duration_ms": round(elapsed * 1000, 2),
                },
            )
