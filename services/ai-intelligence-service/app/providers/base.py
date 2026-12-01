"""Provider abstraction. Real providers are added by the AI feature spec."""

from __future__ import annotations

import asyncio
from abc import ABC, abstractmethod

from app.schemas.suggestion import (
    DescriptionRequest,
    DescriptionSuggestion,
    ImageAnalysisRequest,
    ListingSuggestion,
    NameCategoryRequest,
    SuggestionRequest,
)


class ProviderError(Exception):
    """Stable provider failure. The message never carries provider output or input."""

    code = "AI_PROVIDER_UNAVAILABLE"


class ProviderTimeoutError(ProviderError):
    code = "AI_PROVIDER_TIMEOUT"


class AiProvider(ABC):
    name: str

    @abstractmethod
    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        """Return a suggestion with confidence and uncertainty. Never a certified claim."""

    @abstractmethod
    async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion:
        """Suggest items from an Image_Reference. Never a certified claim."""

    @abstractmethod
    async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
        """Suggest a name and category hint from text. Never a certified claim."""

    @abstractmethod
    async def generate_description(self, request: DescriptionRequest) -> DescriptionSuggestion:
        """Suggest a description. Never a safety, expiry, temperature or quantity claim."""

    @abstractmethod
    async def is_ready(self) -> bool:
        """Cheap readiness probe. Must not call a paid or slow upstream."""


async def call_with_timeout(
    provider: AiProvider, request: SuggestionRequest, timeout_ms: int
) -> ListingSuggestion:
    """Run a provider call under a hard timeout. Any failure becomes a stable ProviderError."""
    try:
        async with asyncio.timeout(timeout_ms / 1000):
            return await provider.suggest_listing(request)
    except TimeoutError as exc:
        raise ProviderTimeoutError(ProviderTimeoutError.code) from exc
    except ProviderError:
        raise
    except Exception as exc:
        raise ProviderError(ProviderError.code) from exc
