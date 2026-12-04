from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.providers.base import AiProvider
from app.providers.stub import StubProvider
from app.schemas.suggestion import ListingSuggestion, SuggestionRequest
from tests.conftest import LogCapture


def test_health(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "ai-intelligence-service"}


def test_ready_ok(client: TestClient) -> None:
    response = client.get("/ready")
    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "ai-intelligence-service",
        "checks": {"provider-stub": "up"},
    }


class DownProvider(StubProvider):
    async def is_ready(self) -> bool:
        return False


def test_ready_degraded_when_optional_provider_down(settings: Settings) -> None:
    with TestClient(create_app(settings, DownProvider())) as client:
        response = client.get("/ready")
    assert response.status_code == 200
    assert response.json()["status"] == "degraded"
    assert response.json()["checks"] == {"provider-stub": "down"}


def test_ready_fails_while_shutting_down(app: FastAPI, client: TestClient) -> None:
    app.state.shutting_down = True
    response = client.get("/ready")
    assert response.status_code == 503
    assert response.json()["status"] == "fail"


class RaisingProvider(StubProvider):
    async def is_ready(self) -> bool:
        raise RuntimeError("secret detail")


def test_ready_never_exposes_check_error_text(settings: Settings) -> None:
    with TestClient(create_app(settings, RaisingProvider())) as client:
        response = client.get("/ready")
    assert "secret" not in response.text
    assert response.json()["checks"] == {"provider-stub": "down"}


def test_ready_fails_when_database_down_but_health_stays_ok() -> None:
    settings = Settings.from_env({"AI_DATABASE_URL": "postgresql://ai_rt:hunter2@127.0.0.1:1/db"})
    with TestClient(create_app(settings)) as client:
        ready = client.get("/ready")
        health = client.get("/health")
    assert ready.status_code == 503
    assert ready.json() == {
        "status": "fail",
        "service": "ai-intelligence-service",
        "checks": {"provider-stub": "up", "database": "down"},
    }
    assert "hunter2" not in ready.text
    assert "127.0.0.1" not in ready.text
    assert health.status_code == 200
    assert health.json()["status"] == "ok"


def test_metrics_prometheus_text_with_route_labels(client: TestClient) -> None:
    client.get("/health")
    client.get("/no-such-route")
    response = client.get("/metrics")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/plain")
    assert "# TYPE http_requests_total counter" in response.text
    assert 'route="/health"' in response.text
    assert 'route="unmatched"' in response.text


def test_metrics_disabled_returns_empty_404() -> None:
    settings = Settings.from_env({"METRICS_ENABLED": "false"})
    with TestClient(create_app(settings)) as client:
        response = client.get("/metrics")
    assert response.status_code == 404
    assert response.content == b""


def test_settings_reject_invalid_values() -> None:
    import pytest
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        Settings.from_env({"PORT": "0"})
    with pytest.raises(ValidationError):
        Settings.from_env({"AI_PROVIDER": "unknown"})


def test_api_key_is_not_in_settings_repr() -> None:
    settings = Settings.from_env({"AI_API_KEY": "super-secret-key"})
    assert "super-secret-key" not in repr(settings)


def test_request_log_has_no_query_string(client: TestClient, logs: LogCapture) -> None:
    client.get("/health?email=a@example.com")
    assert "example.com" not in logs.text
    assert '"route":"/health"' in logs.text


def test_provider_interface_is_abstract() -> None:
    assert issubclass(StubProvider, AiProvider)
    assert ListingSuggestion is not None and SuggestionRequest is not None
