"""Correlation ID handling (header x-correlation-id)."""

from __future__ import annotations

import re
import uuid
from contextvars import ContextVar

CORRELATION_HEADER = "x-correlation-id"
# Same pattern as libs/contracts/schemas/error-envelope.schema.json.
CORRELATION_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,128}$")

_correlation_id: ContextVar[str | None] = ContextVar("correlation_id", default=None)


def resolve_correlation_id(inbound: str | None) -> str:
    """Echo a valid inbound value, otherwise generate one."""
    if inbound is not None and CORRELATION_PATTERN.fullmatch(inbound):
        return inbound
    return uuid.uuid4().hex


def set_correlation_id(value: str) -> None:
    _correlation_id.set(value)


def get_correlation_id() -> str:
    """Current correlation ID, or a fresh one outside a request."""
    return _correlation_id.get() or uuid.uuid4().hex
