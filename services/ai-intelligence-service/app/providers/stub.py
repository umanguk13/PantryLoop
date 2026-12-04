"""Stub provider. Performs no analysis and always reports that it has no suggestion."""

from __future__ import annotations

from app.providers.base import AiProvider
from app.schemas.suggestion import (
    DescriptionRequest,
    DescriptionSuggestion,
    ImageAnalysisRequest,
    ListingSuggestion,
    NameCategoryRequest,
    SuggestionRequest,
)


class StubProvider(AiProvider):
    name = "stub"

    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        return ListingSuggestion(
            items=[],
            overall_confidence=0.0,
            uncertainty="no_suggestion",
            provider=self.name,
        )

    async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion:
        return self._empty_listing()

    async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
        return self._empty_listing()

    async def generate_description(self, request: DescriptionRequest) -> DescriptionSuggestion:
        return DescriptionSuggestion(description="", confidence=0.0, uncertainty="no_suggestion")

    def _empty_listing(self) -> ListingSuggestion:
        return ListingSuggestion(
            items=[],
            overall_confidence=0.0,
            uncertainty="no_suggestion",
            provider=self.name,
        )

    async def is_ready(self) -> bool:
        return True
