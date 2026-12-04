from __future__ import annotations

import json
import re

from fastapi import FastAPI
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from pydantic import BaseModel, ConfigDict

from tests.conftest import REPO_ROOT, LogCapture

ENVELOPE_SCHEMA = json.loads(
    (REPO_ROOT / "libs/contracts/schemas/error-envelope.schema.json").read_text(encoding="utf-8")
)


def assert_envelope(body: dict[str, object], code: str) -> dict[str, object]:
    Draft202012Validator(ENVELOPE_SCHEMA).validate(body)
    error = body["error"]
    assert isinstance(error, dict)
    assert error["code"] == code
    return error


def test_correlation_id_generated_when_absent(client: TestClient) -> None:
    response = client.get("/health")
    assert re.fullmatch(r"[A-Za-z0-9._-]{1,128}", response.headers["x-correlation-id"])


def test_valid_inbound_correlation_id_is_echoed_and_logged(
    client: TestClient, logs: LogCapture
) -> None:
    response = client.get("/health", headers={"x-correlation-id": "abc-123"})
    assert response.headers["x-correlation-id"] == "abc-123"
    entries = [json.loads(line) for line in logs.text.splitlines()]
    assert entries
    assert all(e["correlationId"] == "abc-123" for e in entries)


def test_invalid_inbound_correlation_id_is_replaced(client: TestClient) -> None:
    response = client.get("/health", headers={"x-correlation-id": "bad value!<script>"})
    assert response.headers["x-correlation-id"] != "bad value!<script>"
    assert re.fullmatch(r"[A-Za-z0-9._-]{1,128}", response.headers["x-correlation-id"])


def test_not_found_uses_envelope_with_correlation_id(client: TestClient) -> None:
    response = client.get("/nope", headers={"x-correlation-id": "cid-404"})
    assert response.status_code == 404
    error = assert_envelope(response.json(), "NOT_FOUND")
    assert error["correlationId"] == "cid-404"
    assert response.headers["x-correlation-id"] == "cid-404"


def test_openapi_and_docs_routes_are_not_exposed(client: TestClient) -> None:
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404


def test_method_not_allowed_uses_envelope(client: TestClient) -> None:
    response = client.post("/health")
    assert response.status_code == 405
    assert_envelope(response.json(), "METHOD_NOT_ALLOWED")


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str


def test_validation_error_does_not_echo_submitted_values(app: FastAPI) -> None:
    async def create(payload: Payload) -> dict[str, str]:
        return {"name": payload.name}

    app.add_api_route("/test-validation", create, methods=["POST"])
    with TestClient(app) as client:
        response = client.post(
            "/test-validation",
            json={"name": 12345, "address": "12 Private Road, Ahmedabad", "phone": "9999988888"},
        )
    assert response.status_code == 422
    body = response.json()
    error = assert_envelope(body, "VALIDATION_FAILED")
    for secret in ("Private Road", "9999988888", "12345"):
        assert secret not in response.text
    assert error["details"]["fields"]  # type: ignore[index]


def test_unhandled_error_is_safe_and_logged_without_message(app: FastAPI, logs: LogCapture) -> None:
    async def boom() -> None:
        raise RuntimeError("leak: donor@example.com 12 Private Road")

    app.add_api_route("/test-boom", boom, methods=["GET"])
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/test-boom", headers={"x-correlation-id": "cid-500"})
    assert response.status_code == 500
    error = assert_envelope(response.json(), "INTERNAL_ERROR")
    assert error["correlationId"] == "cid-500"
    assert response.headers["x-correlation-id"] == "cid-500"
    assert "Traceback" not in response.text
    assert "donor@example.com" not in response.text
    assert "donor@example.com" not in logs.text
    assert "Private Road" not in logs.text
    assert "RuntimeError" in logs.text
