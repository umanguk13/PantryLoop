"""Structured JSON logs. Only allow-listed fields are emitted."""

from __future__ import annotations

import json
import logging
import sys
from datetime import UTC, datetime
from typing import Any

from app.core.correlation import get_correlation_id

# Fields a log call may attach through `extra=`. Anything else is dropped so tokens,
# addresses, phone numbers and emails cannot leak through by accident.
#
# PL-005 analysis fields: operation (Analysis_Operation or confirmation/history kind), outcome,
# provider (provider name only), attempt_count, latency_ms, quota_decision, analysis_id.
# The correlation ID is always emitted by the formatter. Never add donor text, image bytes or
# references, tokens, addresses, emails, phones or raw provider errors.
ALLOWED_FIELDS = frozenset(
    {
        "method",
        "route",
        "status",
        "duration_ms",
        "error_code",
        "provider",
        "event",
        "operation",
        "outcome",
        "attempt_count",
        "latency_ms",
        "quota_decision",
        "analysis_id",
    }
)


class JsonFormatter(logging.Formatter):
    def __init__(self, service_name: str) -> None:
        super().__init__()
        self._service = service_name

    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "timestamp": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname.lower(),
            "service": self._service,
            "correlationId": get_correlation_id(),
            "message": record.getMessage(),
        }
        for key in ALLOWED_FIELDS:
            if key in record.__dict__:
                entry[key] = record.__dict__[key]
        if record.exc_info and record.exc_info[0] is not None:
            # Exception type only. Messages and tracebacks may contain private data.
            entry["errorType"] = record.exc_info[0].__name__
        return json.dumps(entry, separators=(",", ":"), default=str)


class _ServiceHandler(logging.StreamHandler):  # type: ignore[type-arg]
    """Marker subclass so the handler is attached once per logger."""


def get_logger(service_name: str, level: str = "INFO") -> logging.Logger:
    logger = logging.getLogger(f"pantryloop.{service_name}")
    logger.setLevel(level)
    logger.propagate = False
    if not any(isinstance(h, _ServiceHandler) for h in logger.handlers):
        logger.addHandler(_ServiceHandler(sys.stdout))
    for handler in logger.handlers:
        handler.setFormatter(JsonFormatter(service_name))
    return logger
