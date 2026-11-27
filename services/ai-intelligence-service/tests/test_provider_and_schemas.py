from __future__ import annotations

import asyncio

import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.providers.base import (
    AiProvider,
    ProviderError,
    ProviderTimeoutError,
    call_with_timeout,
)
from app.providers.factory import create_provider
from app.providers.stub import StubProvider
from app.schemas.suggestion import ListingSuggestion, SuggestedItem, SuggestionRequest

REQUEST = SuggestionRequest(description="vegetable curry")


class SlowProvider(StubProvider):
    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        await asyncio.sleep(5)
        return await super().suggest_listing(request)


class BrokenProvider(StubProvider):
    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        raise ConnectionError("upstream said: donor@example.com")


async def test_stub_returns_uncertainty_not_a_guess() -> None:
    result = await call_with_timeout(create_provider(Settings.from_env({})), REQUEST, 1000)
    assert result.items == []
    assert result.overall_confidence == 0.0
    assert result.uncertainty == "no_suggestion"
    assert result.is_suggestion_only is True


async def test_timeout_becomes_stable_error() -> None:
    provider: AiProvider = SlowProvider()
    with pytest.raises(ProviderTimeoutError) as info:
        await call_with_timeout(provider, REQUEST, 20)
    assert info.value.code == "AI_PROVIDER_TIMEOUT"


async def test_failure_becomes_stable_error_without_upstream_text() -> None:
    with pytest.raises(ProviderError) as info:
        await call_with_timeout(BrokenProvider(), REQUEST, 1000)
    assert info.value.code == "AI_PROVIDER_UNAVAILABLE"
    assert "donor@example.com" not in str(info.value)


def test_confidence_must_be_between_0_and_1() -> None:
    with pytest.raises(ValidationError):
        SuggestedItem(name="rice", confidence=1.5, uncertainty="none")


def test_unknown_fields_are_rejected() -> None:
    with pytest.raises(ValidationError):
        SuggestedItem.model_validate(
            {"name": "rice", "confidence": 0.5, "uncertainty": "none", "expiry": "2030-01-01"}
        )


def test_suggestion_models_have_no_safety_expiry_temperature_or_quantity_fields() -> None:
    banned = ("safe", "expiry", "expires", "temperature", "quantity", "eligib", "allergen")
    names = {*ListingSuggestion.model_fields, *SuggestedItem.model_fields}
    assert not [n for n in names if any(b in n.lower() for b in banned)]
