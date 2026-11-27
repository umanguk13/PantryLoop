"""Provider selection from settings."""

from __future__ import annotations

from app.core.config import Settings
from app.providers.base import AiProvider
from app.providers.stub import StubProvider


def create_provider(settings: Settings) -> AiProvider:
    # AI_PROVIDER is restricted to "stub" in the skeleton. Real providers extend this.
    return StubProvider()
