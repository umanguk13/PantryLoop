"""Safe error envelope. No stack traces, no echoed input, stable codes."""

from __future__ import annotations

import re
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.correlation import get_correlation_id

_STATUS_CODES: dict[int, tuple[str, str]] = {
    400: ("BAD_REQUEST", "The request is invalid."),
    401: ("UNAUTHENTICATED", "Authentication is required."),
    403: ("FORBIDDEN", "You are not allowed to do this."),
    404: ("NOT_FOUND", "The resource was not found."),
    405: ("METHOD_NOT_ALLOWED", "The method is not allowed for this resource."),
    413: ("PAYLOAD_TOO_LARGE", "The request is too large."),
    429: ("RATE_LIMITED", "Too many requests."),
}
_UNSAFE = re.compile(r"[^A-Za-z0-9_.\[\]-]")


class AppError(Exception):
    """Domain or provider failure with a stable code and a safe message."""

    def __init__(
        self,
        code: str,
        message: str,
        status_code: int,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.headers = headers or {}


def image_reference_invalid() -> AppError:
    """FS-008: malformed, expired or not issued for the caller's organization."""
    return AppError("IMAGE_REFERENCE_INVALID", "The image reference is not valid.", 422)


def ai_quota_exceeded(retry_after_seconds: int) -> AppError:
    """FS-009: Donor_Organization quota exceeded. Carries a Retry-After header."""
    return AppError(
        "AI_QUOTA_EXCEEDED",
        "The AI analysis quota has been reached.",
        429,
        {"Retry-After": str(max(0, int(retry_after_seconds)))},
    )


def policy_not_configured() -> AppError:
    """FS-010: a required policy value is not configured."""
    return AppError("POLICY_NOT_CONFIGURED", "The requested operation is not configured.", 503)


def idempotency_key_required() -> AppError:
    """FS-006: analysis POST without an Idempotency-Key."""
    return AppError("IDEMPOTENCY_KEY_REQUIRED", "An Idempotency-Key header is required.", 400)


def idempotency_key_reused() -> AppError:
    """FS-007: Idempotency-Key reused with a different payload."""
    return AppError(
        "IDEMPOTENCY_KEY_REUSED",
        "The Idempotency-Key was already used with a different request.",
        422,
    )


def confirmation_already_recorded() -> AppError:
    """FS-015: Donor_Confirmation already recorded for the analysis."""
    return AppError("CONFIRMATION_ALREADY_RECORDED", "A confirmation was already recorded.", 409)


def error_body(code: str, message: str, details: dict[str, Any] | None = None) -> dict[str, Any]:
    error: dict[str, Any] = {
        "code": code,
        "message": message,
        "correlationId": get_correlation_id(),
    }
    if details:
        error["details"] = details
    return {"error": error}


def error_response(
    status_code: int, code: str, message: str, details: dict[str, Any] | None = None
) -> JSONResponse:
    return JSONResponse(error_body(code, message, details), status_code=status_code)


def _safe_location(loc: tuple[Any, ...]) -> str:
    """Field path only. User-supplied key names are reduced to a safe character set."""
    return _UNSAFE.sub("_", ".".join(str(part) for part in loc))[:120]


async def _app_error(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, AppError)  # noqa: S101 - narrowing for the type checker
    response = error_response(exc.status_code, exc.code, exc.message)
    for name, value in exc.headers.items():
        response.headers[name] = value
    return response


async def _http_error(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, StarletteHTTPException)  # noqa: S101
    code, message = _STATUS_CODES.get(exc.status_code, ("HTTP_ERROR", "The request failed."))
    response = error_response(exc.status_code, code, message)
    if exc.status_code == 405 and exc.headers and "allow" in exc.headers:
        response.headers["allow"] = exc.headers["allow"]
    return response


async def _validation_error(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)  # noqa: S101
    # Only location and error type are returned. Submitted values and messages are dropped.
    fields = [
        {"location": _safe_location(tuple(e["loc"])), "type": str(e["type"])[:60]}
        for e in exc.errors()[:20]
    ]
    return error_response(
        422, "VALIDATION_FAILED", "The request failed validation.", {"fields": fields}
    )


def register_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(AppError, _app_error)
    app.add_exception_handler(StarletteHTTPException, _http_error)
    app.add_exception_handler(RequestValidationError, _validation_error)
