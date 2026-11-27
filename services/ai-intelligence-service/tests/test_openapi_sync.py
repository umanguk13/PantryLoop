"""The hand-written openapi.yaml must match the app and the real responses."""

from __future__ import annotations

from typing import Any

import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator

from app.core.config import Settings
from app.main import create_app
from app.providers.stub import StubProvider
from tests.conftest import SERVICE_ROOT

SPEC: dict[str, Any] = yaml.safe_load((SERVICE_ROOT / "openapi.yaml").read_text(encoding="utf-8"))


def _operations(spec: dict[str, Any]) -> dict[tuple[str, str], str]:
    return {
        (path, method): op["operationId"]
        for path, item in spec["paths"].items()
        for method, op in item.items()
    }


def test_spec_operations_match_app_routes(app: FastAPI) -> None:
    assert _operations(SPEC) == _operations(app.openapi())


def _problems(res: Any, path: str, status: int) -> list[str]:
    operation = SPEC["paths"][path]["get"]
    declared = operation["responses"]
    response = declared.get(str(status)) or declared["default"]
    if "$ref" in response:
        response = SPEC["components"]["responses"][response["$ref"].rsplit("/", 1)[1]]
    problems: list[str] = []
    for name in response.get("headers", {}):
        if name not in res.headers:
            problems.append(f"header {name} missing")
    content = response.get("content")
    if content is None:
        if res.content:
            problems.append("body must be empty")
        return problems
    media_type = res.headers["content-type"].split(";")[0]
    media = content.get(media_type)
    if media is None:
        return [*problems, f"content type {media_type} undocumented"]
    if media_type.endswith("json"):
        schema = {**media["schema"], "components": SPEC["components"]}
        problems += [e.message for e in Draft202012Validator(schema).iter_errors(res.json())]
    return problems


class DownProvider(StubProvider):
    async def is_ready(self) -> bool:
        return False


def test_real_responses_conform_to_spec(settings: Settings) -> None:
    checks: list[tuple[str, int, Any]] = []
    app = create_app(settings)
    with TestClient(app) as client:
        checks.append(("/health", 200, client.get("/health")))
        checks.append(("/ready", 200, client.get("/ready")))
        checks.append(("/metrics", 200, client.get("/metrics")))
        checks.append(("/health", 404, client.get("/no-such-route")))
        app.state.shutting_down = True
        checks.append(("/ready", 503, client.get("/ready")))
    with TestClient(create_app(settings, DownProvider())) as client:
        checks.append(("/ready", 200, client.get("/ready")))
    with TestClient(create_app(Settings.from_env({"METRICS_ENABLED": "false"}))) as client:
        checks.append(("/metrics", 404, client.get("/metrics")))
    for path, status, res in checks:
        assert res.status_code == status, (path, status)
        assert _problems(res, path, status) == [], (path, status)
