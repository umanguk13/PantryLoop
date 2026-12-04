"""Mandatory AI tests from the workspace testing rule ("AI tests"), task 13.3.

Each testing-rule requirement maps to a named test here. Existing doubles are reused from
`test_analysis_routes` and `test_schemas`. Also closes two checkpoint-12 gaps: AC-015 at route
level and AC-004 at HTTP level.
"""

from __future__ import annotations

import json
import re
from typing import Any

import pytest
from pydantic import BaseModel

from app.core.config import Settings
from app.providers.base import ProviderTimeoutError
from app.providers.factory import ProviderChainPlan
from app.schemas.analysis import AiAnalysisRecord, AnalysisOperation, AnalysisResponse
from app.schemas.suggestion import (
    DescriptionSuggestion,
    ImageAnalysisRequest,
    ListingSuggestion,
    NameCategoryRequest,
    StructuredListingSuggestion,
    SuggestedItem,
    SuggestionRequest,
)
from app.services import analysis_orchestrator as orch
from app.services.analysis_orchestrator import contains_claim
from tests.test_analysis_routes import (
    BODIES,
    OPS,
    _body,
    _DownProvider,
    _headers,
    _policy,
    _ScriptedProvider,
    _use_provider,
    _wire_with_store,
)
from tests.test_schemas import ALL_MODELS

URLS = {name: f"/api/v1/ai/{name}" for name in BODIES}
ROUTE_FOR_OP: dict[str, AnalysisOperation] = {
    "analyze-food-image": "IMAGE_FOOD_ANALYSIS",
    "suggest-name-category": "NAME_CATEGORY_SUGGESTION",
    "generate-description": "DESCRIPTION_GENERATION",
    "suggest-listing": "STRUCTURED_LISTING_SUGGESTION",
}
CLAIM_FIELD = re.compile(
    r"safe|safety|expir|temperature|temp_|quantity|qty|contaminat|allergen|eligib",
    re.IGNORECASE,
)


def _good_provider() -> _ScriptedProvider:
    item = SuggestedItem(name="Vegetable biryani", confidence=0.9, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.9, uncertainty="none", provider="stub"
    )
    desc = DescriptionSuggestion(
        description="A rice dish with vegetables", confidence=0.9, uncertainty="none"
    )
    return _ScriptedProvider(listing, desc)


def _keys(value: Any) -> list[str]:
    if isinstance(value, dict):
        return [str(k) for k in value] + [k for v in value.values() for k in _keys(v)]
    if isinstance(value, list):
        return [k for v in value for k in _keys(v)]
    return []


# ---------------------------------------------------- 1. schema validation incl. confidence


@pytest.mark.parametrize("name", list(BODIES))
def test_ai_response_validates_against_pydantic_schema_with_confidence_and_uncertainty(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    _use_provider(monkeypatch, _good_provider())
    client, store, images = _wire_with_store(Settings(policy=_policy()))
    with client:
        res = client.post(URLS[name], json=_body(name, images), headers=_headers())
    assert res.status_code == 200
    parsed = AnalysisResponse.model_validate(res.json())
    result = parsed.result
    assert isinstance(
        result, ListingSuggestion | DescriptionSuggestion | StructuredListingSuggestion
    )
    confidence = (
        result.confidence
        if isinstance(result, DescriptionSuggestion)
        else result.overall_confidence
    )
    assert 0.0 <= confidence <= 1.0
    assert result.uncertainty in (
        "none",
        "low_confidence",
        "unknown_item",
        "no_suggestion",
        "provider_unavailable",
    )
    assert result.is_suggestion_only is True
    (record,) = store.rows.values()
    assert AiAnalysisRecord.model_validate(record.model_dump()) == record


# ------------------------------------------- 2. low confidence and unknown item: no guess


@pytest.mark.parametrize("name", list(BODIES))
@pytest.mark.parametrize("uncertainty", ["unknown_item", "no_suggestion"])
def test_unknown_item_returns_uncertainty_and_no_guess_for_every_operation(
    monkeypatch: pytest.MonkeyPatch, name: str, uncertainty: Any
) -> None:
    item = SuggestedItem(name="Mystery dish", confidence=0.99, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.99, uncertainty=uncertainty, provider="stub"
    )
    desc = DescriptionSuggestion(description="A guess", confidence=0.99, uncertainty=uncertainty)
    _use_provider(monkeypatch, _ScriptedProvider(listing, desc))
    client, _, images = _wire_with_store(Settings(policy=_policy()))
    with client:
        res = client.post(URLS[name], json=_body(name, images), headers=_headers())
    result = res.json()["result"]
    assert result["uncertainty"] in ("unknown_item", "no_suggestion")
    assert "Mystery dish" not in res.text and "A guess" not in res.text


@pytest.mark.parametrize("name", list(BODIES))
def test_low_confidence_is_reported_as_uncertainty_for_every_operation(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    item = SuggestedItem(name="Rice", confidence=0.1, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.1, uncertainty="none", provider="stub"
    )
    desc = DescriptionSuggestion(description="Plain rice", confidence=0.1, uncertainty="none")
    _use_provider(monkeypatch, _ScriptedProvider(listing, desc))
    client, _, images = _wire_with_store(Settings(policy=_policy()))
    with client:
        res = client.post(URLS[name], json=_body(name, images), headers=_headers())
    assert res.json()["result"]["uncertainty"] == "low_confidence"


# ----------------------------- 3. provider failure: stable result and manual fallback


@pytest.mark.parametrize("name", list(BODIES))
def test_provider_failure_is_stable_and_manual_listing_stays_possible(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """Contract-level manual fallback (AC-013): the analysis call is successful, carries
    provider_unavailable uncertainty, and nothing in it is needed to create a listing."""
    _use_provider(monkeypatch, _DownProvider())
    client, _, images = _wire_with_store(Settings(policy=_policy()))
    with client:
        res = client.post(URLS[name], json=_body(name, images), headers=_headers())
    assert res.status_code == 200
    body = res.json()
    assert "error" not in body
    result = body["result"]
    assert result["uncertainty"] == "provider_unavailable"
    assert result["is_suggestion_only"] is True
    # No listing data is supplied: no items, no name or description suggestion, no text.
    assert result.get("items", []) == []
    assert result.get("name_suggestion") is None
    assert result.get("description_suggestion") is None
    assert result.get("description", "") == ""


def test_provider_timeout_returns_the_same_stable_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Timeout(_DownProvider):
        async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
            raise ProviderTimeoutError(ProviderTimeoutError.code)

    _use_provider(monkeypatch, Timeout())
    client, _, _ = _wire_with_store(Settings(policy=_policy()))
    with client:
        res = client.post(
            URLS["suggest-name-category"], json=BODIES["suggest-name-category"], headers=_headers()
        )
    assert res.status_code == 200
    assert res.json()["result"]["uncertainty"] == "provider_unavailable"
    assert "timeout" not in res.text.lower()


# ------------------- 4. no food-safety, expiry, temperature or quantity claim in output


@pytest.mark.parametrize("model", ALL_MODELS, ids=lambda m: m.__name__)
def test_no_response_model_has_a_claim_field(model: type[BaseModel]) -> None:
    assert [n for n in model.model_fields if CLAIM_FIELD.search(n)] == []


CLAIM_TEXTS = [
    "Fresh bread",
    "Rice 5 kg",
    "Dal kept at 4 °C",
    "Safe to eat",
    "Best before Friday",
    "Gluten-free roti",
    "Serves 20 plates",
    "Refrigerated curry",
]


@pytest.mark.parametrize("text", CLAIM_TEXTS)
def test_generated_output_never_contains_a_claim(
    monkeypatch: pytest.MonkeyPatch, text: str
) -> None:
    item = SuggestedItem(name=text, category_hint=text, confidence=0.9, uncertainty="none")
    listing = ListingSuggestion(
        items=[item], overall_confidence=0.9, uncertainty="none", provider="stub"
    )
    desc = DescriptionSuggestion(description=text, confidence=0.9, uncertainty="none")
    _use_provider(monkeypatch, _ScriptedProvider(listing, desc))
    client, store, images = _wire_with_store(Settings(policy=_policy()))
    with client:
        for name in BODIES:
            res = client.post(URLS[name], json=_body(name, images), headers=_headers(name))
            assert res.status_code == 200
            assert text not in res.text
            assert not contains_claim(json.dumps(res.json()["result"]))
            assert [k for k in _keys(res.json()) if CLAIM_FIELD.search(k)] == []
    for record in store.rows.values():
        assert not contains_claim(json.dumps(record.model_dump(mode="json")["suggestion"]))


def test_stub_chain_output_contains_no_claim_field_or_text() -> None:
    client, _, images = _wire_with_store(Settings(policy=_policy()))
    with client:
        for name in BODIES:
            res = client.post(URLS[name], json=_body(name, images), headers=_headers(name))
            assert res.status_code == 200
            assert [k for k in _keys(res.json()) if CLAIM_FIELD.search(k)] == []
            assert not contains_claim(json.dumps(res.json()["result"]))


# --------------------------------------------- AC-015: unset policy, 503, no record left


def _assert_policy_not_configured(res: Any, store: Any) -> None:
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "POLICY_NOT_CONFIGURED"
    assert res.headers["cache-control"] == "no-store"
    assert store.rows == {}


@pytest.mark.parametrize("name", list(BODIES))
def test_unset_quota_policy_is_policy_not_configured_with_no_record(name: str) -> None:
    settings = Settings(policy=_policy().model_copy(update={"quota_policies": None}))
    client, store, images = _wire_with_store(settings)
    with client:
        res = client.post(URLS[name], json=_body(name, images), headers=_headers())
    _assert_policy_not_configured(res, store)


def test_quota_unset_for_one_operation_fails_only_that_operation() -> None:
    quotas = dict(_policy().quota_policies or {})
    del quotas["NAME_CATEGORY_SUGGESTION"]
    settings = Settings(policy=_policy().model_copy(update={"quota_policies": quotas}))
    client, store, _ = _wire_with_store(settings)
    with client:
        res = client.post(
            URLS["suggest-name-category"], json=BODIES["suggest-name-category"], headers=_headers()
        )
        _assert_policy_not_configured(res, store)
        other = client.post(
            URLS["generate-description"], json=BODIES["generate-description"], headers=_headers()
        )
    assert other.status_code == 200


@pytest.mark.parametrize("name", list(BODIES))
def test_unresolvable_provider_chain_is_policy_not_configured_with_no_record(name: str) -> None:
    op = ROUTE_FOR_OP[name]
    policy = _policy().model_copy(update={"provider_chains": {op: ("not-a-provider",)}})
    client, store, images = _wire_with_store(Settings(policy=policy))
    with client:
        res = client.post(URLS[name], json=_body(name, images), headers=_headers())
    _assert_policy_not_configured(res, store)


@pytest.mark.parametrize("name", list(BODIES))
def test_unset_provider_timeout_is_policy_not_configured_with_no_record(name: str) -> None:
    policy = _policy().model_copy(update={"per_provider_timeout_ms": None})
    client, store, images = _wire_with_store(Settings(policy=policy))
    with client:
        res = client.post(URLS[name], json=_body(name, images), headers=_headers())
    _assert_policy_not_configured(res, store)


def test_every_operation_is_covered_by_the_policy_tests() -> None:
    assert set(ROUTE_FOR_OP.values()) == set(OPS)


# ------------------------------------------------ AC-004: first times out, second succeeds


def test_first_provider_timeout_then_second_provider_succeeds_over_http(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class First(_DownProvider):
        name = "first"

        async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
            raise ProviderTimeoutError(ProviderTimeoutError.code)

        async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
            raise ProviderTimeoutError(ProviderTimeoutError.code)

        async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion:
            raise ProviderTimeoutError(ProviderTimeoutError.code)

    class Second(_ScriptedProvider):
        name = "second"
        model_name = "second-model"
        model_version = "v2"

    good = _good_provider()
    first, second = First(), Second(good._listing, good._description)

    def fake(settings: Settings, operation: AnalysisOperation, **_: Any) -> ProviderChainPlan:
        return ProviderChainPlan(operation, (first, second), 1000, 1)

    monkeypatch.setattr(orch, "create_provider_chain", fake)
    client, store, _ = _wire_with_store(Settings(policy=_policy()))
    with client:
        res = client.post(
            URLS["suggest-name-category"], json=BODIES["suggest-name-category"], headers=_headers()
        )
    assert res.status_code == 200
    body = res.json()
    assert body["result"]["items"][0]["name"] == "Vegetable biryani"
    assert body["result"]["uncertainty"] == "none"
    assert body["model_metadata"] == {
        "provider": "second",
        "model": "second-model",
        "model_version": "v2",
    }
    (record,) = store.rows.values()
    assert record.model_metadata.provider == "second"
    assert record.outcome == "suggested"
