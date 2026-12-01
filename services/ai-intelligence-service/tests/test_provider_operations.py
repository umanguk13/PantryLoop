from __future__ import annotations

import pytest

from app.providers.base import AiProvider
from app.providers.stub import StubProvider
from app.schemas.suggestion import (
    DescriptionRequest,
    ImageAnalysisRequest,
    NameCategoryRequest,
    SuggestionRequest,
)


async def test_stub_implements_all_four_operations_with_no_suggestion() -> None:
    provider: AiProvider = StubProvider()
    results = [
        await provider.suggest_listing(SuggestionRequest(description="dal")),
        await provider.analyze_food_image(ImageAnalysisRequest(image_reference="ref-1")),
        await provider.suggest_name_category(NameCategoryRequest(text="dal")),
    ]
    for result in results:
        assert result.items == []
        assert result.overall_confidence == 0.0
        assert result.uncertainty == "no_suggestion"
        assert result.provider == "stub"
    desc = await provider.generate_description(DescriptionRequest(name="dal"))
    assert desc.description == ""
    assert desc.confidence == 0.0
    assert desc.uncertainty == "no_suggestion"
    assert desc.is_suggestion_only is True


def test_ai_provider_new_methods_are_abstract() -> None:
    assert {
        "analyze_food_image",
        "suggest_name_category",
        "generate_description",
        "suggest_listing",
        "is_ready",
    } <= AiProvider.__abstractmethods__


def test_partial_provider_cannot_be_instantiated() -> None:
    class Partial(AiProvider):
        name = "partial"

        async def suggest_listing(self, request: SuggestionRequest):  # type: ignore[no-untyped-def]
            raise NotImplementedError

        async def is_ready(self) -> bool:
            return True

    with pytest.raises(TypeError):
        Partial()  # type: ignore[abstract]
