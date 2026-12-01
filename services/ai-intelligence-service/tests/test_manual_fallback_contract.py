"""Manual-fallback contract (PL-005 task 13.3, AC-013).

The AI step is optional. From openapi.yaml: every analysis operation says so and says a provider
failure still lets the donor list manually, and no operation needs a prior analysis. At runtime,
every provider-failure path answers 200 with provider_unavailable uncertainty.
"""

from __future__ import annotations

import re
from typing import Any

import pytest
import yaml

from app.core.config import Settings
from app.providers.base import ProviderTimeoutError
from app.schemas.suggestion import (
    DescriptionRequest,
    DescriptionSuggestion,
    ImageAnalysisRequest,
    ListingSuggestion,
    NameCategoryRequest,
    SuggestionRequest,
)
from tests.conftest import SERVICE_ROOT
from tests.test_analysis_routes import (
    BODIES,
    _body,
    _DownProvider,
    _headers,
    _policy,
    _use_provider,
    _wire_with_store,
)

SPEC: dict[str, Any] = yaml.safe_load((SERVICE_ROOT / "openapi.yaml").read_text(encoding="utf-8"))
AI_PREFIX = "/api/v1/ai"
METHODS = {"get", "post", "put", "patch", "delete"}
ANALYSIS_PATHS = [f"{AI_PREFIX}/{name}" for name in BODIES]
PRECONDITION_WORDING = re.compile(
    r"\b(must|need|needs|required|requires|only after|first)\b"
    r"[^.]*\b(prior|previous|earlier|existing)[^.]*\banalysis\b|"
    r"\bprior analysis\b|\bprevious analysis\b|\bbefore (?:creating|listing)",
    re.IGNORECASE,
)


def _operations() -> list[tuple[str, str, dict[str, Any]]]:
    return [
        (method, path, op)
        for path, item in SPEC["paths"].items()
        for method, op in item.items()
        if method in METHODS
    ]


def _flat(text: str) -> str:
    return " ".join(text.split()).lower()


def test_spec_has_the_four_analysis_operations() -> None:
    posts = {p for m, p, _ in _operations() if m == "post" and p.startswith(AI_PREFIX)}
    assert set(ANALYSIS_PATHS) <= posts


@pytest.mark.parametrize("path", ANALYSIS_PATHS)
def test_analysis_operation_states_ai_is_optional_and_manual_listing_still_works(
    path: str,
) -> None:
    text = _flat(SPEC["paths"][path]["post"]["description"])
    assert "optional" in text
    assert "provider" in text and ("fail" in text)
    assert "manual" in text
    assert "list" in text


@pytest.mark.parametrize("path", ANALYSIS_PATHS)
def test_analysis_operation_documents_200_for_provider_failure_not_an_error(path: str) -> None:
    op = SPEC["paths"][path]["post"]
    assert "200" in op["responses"]
    assert "provider_unavailable" in _flat(op["description"])
    # No documented status is dedicated to a provider failure.
    for code, resp in op["responses"].items():
        if code == "200":
            continue
        ref = resp.get("$ref", "")
        desc = _flat(SPEC["components"]["responses"][ref.rsplit("/", 1)[-1]]["description"])
        assert "provider" not in desc or "list manually" in desc


def test_no_route_is_a_precondition_for_listing_creation() -> None:
    # The service defines no listing creation route and no route that gates one.
    paths = list(SPEC["paths"])
    assert not [p for p in paths if "listing" in p.replace("suggest-listing", "")]
    for path in ANALYSIS_PATHS:
        op = SPEC["paths"][path]["post"]
        # An analysis never needs an earlier analysis: no analysis_id input of any kind.
        assert not [p for p in op.get("parameters", []) if "analysis_id" in str(p)]
        assert "{analysis_id}" not in path
        schema_ref = op["requestBody"]["content"]["application/json"]["schema"]["$ref"]
        request = SPEC["components"]["schemas"][schema_ref.rsplit("/", 1)[-1]]
        assert "analysis_id" not in request["properties"]
        assert "analysis_id" not in request.get("required", [])
        # The only required header is the idempotency key.
        required = [
            p
            for p in op.get("parameters", [])
            if SPEC["components"]["parameters"][p["$ref"].rsplit("/", 1)[-1]].get("required")
        ]
        assert [p["$ref"].rsplit("/", 1)[-1] for p in required] == ["IdempotencyKey"]


def test_no_operation_documents_a_prior_analysis_or_listing_gate() -> None:
    for method, path, op in _operations():
        text = _flat(f"{op.get('summary', '')} {op.get('description', '')}")
        assert not PRECONDITION_WORDING.search(text), f"{method} {path}"
    assert not PRECONDITION_WORDING.search(_flat(SPEC["info"]["description"]))
    assert "optional for listing creation" in _flat(SPEC["info"]["description"])


class _TimeoutProvider(_DownProvider):
    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        raise ProviderTimeoutError(ProviderTimeoutError.code)

    async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion:
        raise ProviderTimeoutError(ProviderTimeoutError.code)

    async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
        raise ProviderTimeoutError(ProviderTimeoutError.code)

    async def generate_description(self, request: DescriptionRequest) -> DescriptionSuggestion:
        raise ProviderTimeoutError(ProviderTimeoutError.code)


@pytest.mark.parametrize("provider_cls", [_DownProvider, _TimeoutProvider])
@pytest.mark.parametrize("name", list(BODIES))
def test_every_provider_failure_path_returns_200_with_provider_unavailable(
    monkeypatch: pytest.MonkeyPatch, name: str, provider_cls: type[_DownProvider]
) -> None:
    _use_provider(monkeypatch, provider_cls())
    client, store, images = _wire_with_store(Settings(policy=_policy()))
    with client:
        res = client.post(f"{AI_PREFIX}/{name}", json=_body(name, images), headers=_headers())
    assert res.status_code == 200
    body = res.json()
    assert "error" not in body
    assert body["result"]["uncertainty"] == "provider_unavailable"
    (record,) = store.rows.values()
    assert record.outcome == "provider_unavailable"
