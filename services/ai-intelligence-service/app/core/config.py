"""Environment configuration, validated at startup."""

from __future__ import annotations

import os
from collections.abc import Mapping
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr

LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]


class Settings(BaseModel):
    """Service settings. Names follow the environment inventory in design.md."""

    model_config = ConfigDict(frozen=True)

    service_name: str = "ai-intelligence-service"
    port: int = Field(default=8000, ge=1, le=65535)
    log_level: LogLevel = "INFO"
    metrics_enabled: bool = True
    ai_provider: Literal["stub"] = "stub"
    # Never logged or returned. Unused by the stub provider.
    ai_api_key: SecretStr = SecretStr("")
    # Skeleton default. The production value is decided in the AI feature spec.
    ai_timeout_ms: int = Field(default=5000, ge=1, le=120_000)

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Settings:
        source = os.environ if env is None else env
        mapping = {
            "service_name": "SERVICE_NAME",
            "port": "PORT",
            "log_level": "LOG_LEVEL",
            "metrics_enabled": "METRICS_ENABLED",
            "ai_provider": "AI_PROVIDER",
            "ai_api_key": "AI_API_KEY",
            "ai_timeout_ms": "AI_TIMEOUT_MS",
        }
        values = {field: source[name] for field, name in mapping.items() if name in source}
        return cls.model_validate(values)
