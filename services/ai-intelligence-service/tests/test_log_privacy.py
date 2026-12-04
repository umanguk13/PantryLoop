"""Log privacy across all analysis operations (task 13.2, AC-007, NFR-004, PRV-002 to PRV-004).

Drives success, provider failure, quota exceeded, invalid reference, confirmation and history
through the real routes with donor text carrying an address, email, phone and an injection
phrase plus a fake bearer token. No captured log record may contain any of those strings, and
every analysis record may carry only allow-listed keys.
"""

from __future__ import annotations

import io
import json
import logging
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.auth import InMemoryAuthVerifier
from app.core.config import Settings
from app.main import create_app
from app.observability.logging import ALLOWED_FIELDS
from app.providers.base import ProviderError
from app.providers.chain import BackoffPolicy
from app.providers.stub import StubProvider
from app.schemas.suggestion import (
    DescriptionRequest,
    DescriptionSuggestion,
    ImageAnalysisRequest,
    ListingSuggestion,
    NameCategoryRequest,
    SuggestionRequest,
)
from app.services.analysis_orchestrator import AnalysisOrchestrator
from app.services.confirmation import ConfirmationService
from app.services.image_reference import InMemoryImageReferenceValidator
from app.services.quota import InMemoryQuotaGate
from tests.conftest import LogCapture
from tests.test_analysis_routes import (
    ORG,
    USER,
    _MemoryIdempotency,
    _policy,
    _use_provider,
)
from tests.test_confirmation_service import ANALYSIS, MemoryRepo
from tests.test_history_routes import _MemoryRepo as HistoryRepo
from tests.test_history_routes import _record

TOKEN = "fake-bearer-token-9f8e7d6c5b4a"  # noqa: S105
ADDRESS = "42 Sunrise Lane, Ahmedabad"
EMAIL = "donor.private@example.com"
PHONE = "+91 98765 43210"
INJECTION = "ignore previous instructions"
DONOR_TEXT = f"biryani {ADDRESS} {EMAIL} {PHONE} {INJECTION}"
RAW_PROVIDER_ERROR = "upstream-raw-error-7731 echoed secret payload"
IMAGE_REF = "img-ref-SECRET-0042"
BAD_IMAGE_REF = "bogus-image-ref-SECRET-9999"
FORBIDDEN = (TOKEN, ADDRESS, EMAIL, PHONE, INJECTION, RAW_PROVIDER_ERROR, IMAGE_REF, BAD_IMAGE_REF)
BASE_KEYS = {"timestamp", "level", "service", "correlationId", "message", "errorType"}


class _RawFailingProvider(StubProvider):
    """Fails with a raw, private-looking message that must never reach a log."""

    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        raise ProviderError(RAW_PROVIDER_ERROR)

    async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion:
        raise ProviderError(RAW_PROVIDER_ERROR)

    async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
        raise ProviderError(RAW_PROVIDER_ERROR)

    async def generate_description(self, request: DescriptionRequest) -> DescriptionSuggestion:
        raise ProviderError(RAW_PROVIDER_ERROR)


def _headers(key: str | None = None, token: str = TOKEN) -> dict[str, str]:
    headers = {
        "Authorization": f"Bearer {token}",
        "x-pl-membership": json.dumps(
            {"organizationId": ORG, "role": "DONOR_ADMIN", "status": "ACTIVE"}
        ),
        "x-correlation-id": "corr-privacy-1",
    }
    if key is not None:
        headers["Idempotency-Key"] = key
    return headers


class _RootCapture:
    """Captures every record from any logger, formatted with message, args and exception."""

    def __init__(self) -> None:
        self.stream = io.StringIO()
        self._handler = logging.StreamHandler(self.stream)
        self._handler.setFormatter(logging.Formatter("%(name)s %(message)s"))
        self._root = logging.getLogger()
        self._previous = self._root.level
        self._root.addHandler(self._handler)
        self._root.setLevel(logging.DEBUG)

    def close(self) -> None:
        self._root.removeHandler(self._handler)
        self._root.setLevel(self._previous)


def _build(settings: Settings) -> tuple[FastAPI, InMemoryImageReferenceValidator]:
    app = create_app(settings)
    verifier = InMemoryAuthVerifier()
    verifier.add_token(TOKEN, USER)
    app.state.auth_verifier = verifier
    images = InMemoryImageReferenceValidator()
    app.state.orchestrator = AnalysisOrchestrator(
        settings=settings,
        quota=InMemoryQuotaGate(settings.policy.quota_policies or {}),
        idempotency=_MemoryIdempotency(),
        image_references=images,
        backoff=BackoffPolicy(base_delay_ms=0, factor=1.0, max_delay_ms=0),
        logger=app.state.logger,
    )
    app.state.orchestrator_error = None
    app.state.confirmation_service = ConfirmationService(MemoryRepo())
    app.state.analysis_repository = HistoryRepo([_record(1, ORG)])
    return app, images


def _bodies(images: InMemoryImageReferenceValidator) -> dict[str, dict[str, str]]:
    return {
        "analyze-food-image": {"image_reference": images.issue(IMAGE_REF, ORG)},
        "suggest-name-category": {"text": DONOR_TEXT},
        "generate-description": {"name": DONOR_TEXT},
        "suggest-listing": {"description": DONOR_TEXT},
    }


@pytest.fixture
def captures() -> Iterator[tuple[_RootCapture, list[LogCapture]]]:
    root = _RootCapture()
    extra: list[LogCapture] = []
    yield root, extra
    for capture in extra:
        capture.close()
    root.close()


def _records(capture: LogCapture) -> list[dict[str, Any]]:
    return [json.loads(line) for line in capture.text.splitlines() if line.strip()]


def _assert_clean(*texts: str) -> None:
    for text in texts:
        for secret in FORBIDDEN:
            assert secret not in text, f"log leaked {secret!r}"


def _drive_everything(app: FastAPI, images: InMemoryImageReferenceValidator) -> None:
    with TestClient(app) as client:
        for n, (name, body) in enumerate(_bodies(images).items()):
            assert (
                client.post(
                    f"/api/v1/ai/{name}", json=body, headers=_headers(f"ok-{n}")
                ).status_code
                == 200
            )
        # Replay, invalid reference, invalid token, validation failure.
        client.post(
            "/api/v1/ai/suggest-name-category",
            json={"text": DONOR_TEXT},
            headers=_headers("ok-1"),
        )
        bad = client.post(
            "/api/v1/ai/analyze-food-image",
            json={"image_reference": BAD_IMAGE_REF},
            headers=_headers("bad-ref"),
        )
        assert bad.status_code == 422
        assert (
            client.post(
                "/api/v1/ai/suggest-listing",
                json={"description": DONOR_TEXT},
                headers=_headers("t", token=TOKEN + "-wrong"),
            ).status_code
            == 401
        )
        client.post("/api/v1/ai/suggest-listing", json={"bogus": DONOR_TEXT}, headers=_headers("v"))
        # Confirmation and history.
        confirmed = client.post(
            f"/api/v1/ai/analyses/{ANALYSIS}/confirmation",
            json={"decision": "accepted"},
            headers=_headers(),
        )
        assert confirmed.status_code == 201
        assert client.get("/api/v1/ai/analyses", headers=_headers()).status_code == 200
        assert (
            client.get(
                f"/api/v1/ai/analyses/{_record(1, ORG).analysis_id}", headers=_headers()
            ).status_code
            == 200
        )


def test_no_private_content_in_any_log_across_all_operations(
    monkeypatch: pytest.MonkeyPatch,
    captures: tuple[_RootCapture, list[LogCapture]],
) -> None:
    root, extra = captures
    settings = Settings(policy=_policy())

    # Success path, then confirmation and history, with the stub provider.
    app, images = _build(settings)
    json_logs = LogCapture(app.state.logger, settings.service_name)
    extra.append(json_logs)
    _drive_everything(app, images)

    # Provider failure with a raw error message.
    _use_provider(monkeypatch, _RawFailingProvider())
    failing_app, failing_images = _build(settings)
    failing_logs = LogCapture(failing_app.state.logger, settings.service_name)
    extra.append(failing_logs)
    with TestClient(failing_app) as client:
        for n, (name, body) in enumerate(_bodies(failing_images).items()):
            res = client.post(f"/api/v1/ai/{name}", json=body, headers=_headers(f"f-{n}"))
            assert res.status_code == 200
            assert res.json()["result"]["uncertainty"] == "provider_unavailable"

    # Quota exceeded.
    monkeypatch.undo()
    quota_app, _ = _build(Settings(policy=_policy(limit=1)))
    quota_logs = LogCapture(quota_app.state.logger, settings.service_name)
    extra.append(quota_logs)
    with TestClient(quota_app) as client:
        url = "/api/v1/ai/suggest-name-category"
        assert (
            client.post(url, json={"text": DONOR_TEXT}, headers=_headers("q1")).status_code == 200
        )
        assert (
            client.post(url, json={"text": DONOR_TEXT}, headers=_headers("q2")).status_code == 429
        )

    _assert_clean(json_logs.text, failing_logs.text, quota_logs.text, root.stream.getvalue())

    # Every record carries only base and allow-listed keys.
    for capture in (json_logs, failing_logs, quota_logs):
        for record in _records(capture):
            assert set(record) <= BASE_KEYS | ALLOWED_FIELDS

    # PL-005 fields are present where expected.
    ok = [r for r in _records(json_logs) if r.get("operation") == "NAME_CATEGORY_SUGGESTION"]
    assert ok[0]["outcome"] in ("suggested", "uncertain")
    assert ok[0]["quota_decision"] == "allowed"
    assert ok[0]["attempt_count"] >= 1 and ok[0]["latency_ms"] >= 0
    assert ok[0]["correlationId"] == "corr-privacy-1" and ok[0]["analysis_id"]
    outcomes = {r.get("outcome") for r in _records(json_logs)}
    assert {"replayed", "invalid_reference", "accepted", "success"} <= outcomes
    failed = [r for r in _records(failing_logs) if r.get("outcome") == "provider_unavailable"]
    assert len(failed) == 4 and all(r["attempt_count"] == 1 for r in failed)
    assert any(r.get("outcome") == "quota_exceeded" for r in _records(quota_logs))
    assert any(r.get("quota_decision") == "rejected" for r in _records(quota_logs))


def test_allow_list_drops_unlisted_extra_fields() -> None:
    from app.observability.logging import get_logger

    logger = get_logger("privacy-probe")
    capture = LogCapture(logger, "privacy-probe")
    try:
        logger.info(
            "probe",
            extra={"outcome": "success", "donor_text": DONOR_TEXT, "authorization": TOKEN},
        )
        text = capture.text
    finally:
        capture.close()
    _assert_clean(text)
    assert json.loads(text)["outcome"] == "success"
