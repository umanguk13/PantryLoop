from __future__ import annotations

import io
import logging
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.observability.logging import JsonFormatter

SERVICE_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = SERVICE_ROOT.parent.parent


class LogCapture:
    def __init__(self, logger: logging.Logger, service: str) -> None:
        self.stream = io.StringIO()
        self._handler = logging.StreamHandler(self.stream)
        self._handler.setFormatter(JsonFormatter(service))
        self._logger = logger
        logger.addHandler(self._handler)

    def close(self) -> None:
        self._logger.removeHandler(self._handler)

    @property
    def text(self) -> str:
        return self.stream.getvalue()


@pytest.fixture
def settings() -> Settings:
    return Settings.from_env({})


@pytest.fixture
def app(settings: Settings) -> FastAPI:
    return create_app(settings)


@pytest.fixture
def logs(app: FastAPI, settings: Settings) -> Iterator[LogCapture]:
    capture = LogCapture(app.state.logger, settings.service_name)
    yield capture
    capture.close()


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client
