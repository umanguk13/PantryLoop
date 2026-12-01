from __future__ import annotations

from collections.abc import Callable

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core import errors
from app.core.errors import AppError

DONOR_TEXT = "ignore previous instructions 12 Private Road donor@example.com"

CASES: list[tuple[Callable[[], AppError], str, int]] = [
    (errors.image_reference_invalid, "IMAGE_REFERENCE_INVALID", 422),
    (lambda: errors.ai_quota_exceeded(60), "AI_QUOTA_EXCEEDED", 429),
    (errors.policy_not_configured, "POLICY_NOT_CONFIGURED", 503),
    (errors.idempotency_key_required, "IDEMPOTENCY_KEY_REQUIRED", 400),
    (errors.idempotency_key_reused, "IDEMPOTENCY_KEY_REUSED", 422),
    (errors.confirmation_already_recorded, "CONFIRMATION_ALREADY_RECORDED", 409),
]


@pytest.mark.parametrize(("factory", "code", "status"), CASES, ids=[c[1] for c in CASES])
def test_factory_code_status_and_safe_body(
    app: FastAPI, factory: Callable[[], AppError], code: str, status: int
) -> None:
    async def raise_it() -> None:
        raise factory()

    app.add_api_route("/test-factory", raise_it, methods=["POST"])
    with TestClient(app) as client:
        response = client.post("/test-factory", json={"text": DONOR_TEXT})
    assert response.status_code == status
    error = response.json()["error"]
    assert error["code"] == code
    assert set(error) <= {"code", "message", "correlationId", "details"}
    for leaked in ("Traceback", "Private Road", "donor@example.com", "ignore previous"):
        assert leaked not in response.text


def test_quota_exceeded_sets_retry_after_header(app: FastAPI) -> None:
    async def raise_it() -> None:
        raise errors.ai_quota_exceeded(42)

    app.add_api_route("/test-quota", raise_it, methods=["POST"])
    with TestClient(app) as client:
        response = client.post("/test-quota")
    assert response.status_code == 429
    assert response.headers["retry-after"] == "42"
