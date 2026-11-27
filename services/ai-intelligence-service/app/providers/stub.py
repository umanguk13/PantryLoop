"""Stub provider. Performs no analysis and always reports that it has no suggestion."""

from __future__ import annotations

from app.providers.base import AiProvider
from app.schemas.suggestion import ListingSuggestion, SuggestionRequest


class StubProvider(AiProvider):
    name = "stub"

    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        return ListingSuggestion(
            items=[],
            overall_confidence=0.0,
            uncertainty="no_suggestion",
            provider=self.name,
        )

    async def is_ready(self) -> bool:
        return True
