"""Environment configuration, validated at startup."""

from __future__ import annotations

import json
import os
from collections.abc import Mapping
from typing import Any, Literal
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from app.schemas.analysis import AnalysisOperation

LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]


class QuotaPolicy(BaseModel):
    """Shape of one quota policy. Numbers come from the Product Owner (OD-03), not code."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    limit: int = Field(gt=0)
    window_seconds: int = Field(gt=0)


class BackoffConfig(BaseModel):
    """Retry backoff between provider attempts. Values come from the Product Owner (OD-04)."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    base_delay_ms: int = Field(ge=0)
    factor: float = Field(ge=1)
    max_delay_ms: int = Field(ge=0)


class AiPolicyConfig(BaseModel):
    """Product Owner policy values. `None` means not decided, and callers fail closed
    with POLICY_NOT_CONFIGURED. Unset values never block startup (NFR-008)."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    provider_chains: dict[AnalysisOperation, tuple[str, ...]] | None = None  # OD-01
    per_provider_timeout_ms: dict[str, int] | None = None  # OD-04
    max_attempts_per_provider: int | None = Field(default=None, ge=1)  # OD-04
    quota_policies: dict[AnalysisOperation, QuotaPolicy] | None = None  # OD-03
    low_confidence_threshold: float | None = Field(default=None, ge=0, le=1)  # OD-05
    idempotency_window_seconds: int | None = Field(default=None, gt=0)  # OD-07
    provider_backoff: BackoffConfig | None = None  # OD-04
    # Engineering defaults (OD-12 may adjust). Not subject to POLICY_NOT_CONFIGURED.
    max_donor_text_length: int = Field(default=4000, gt=0)
    max_image_bytes: int = Field(default=8_388_608, gt=0)
    # History list pagination (NFR-006). Engineering defaults, configurable.
    history_default_limit: int = Field(default=20, gt=0)
    history_max_limit: int = Field(default=100, gt=0)

    @field_validator("per_provider_timeout_ms")
    @classmethod
    def _timeouts_positive(cls, value: dict[str, int] | None) -> dict[str, int] | None:
        if value is not None and any(v <= 0 for v in value.values()):
            raise ValueError("per-provider timeouts must be positive")
        return value


# Environment variable -> AiPolicyConfig field. Values are JSON for structured fields.
POLICY_ENV_VARS: dict[str, str] = {
    "provider_chains": "AI_PROVIDER_CHAINS",
    "per_provider_timeout_ms": "AI_PER_PROVIDER_TIMEOUT_MS",
    "max_attempts_per_provider": "AI_MAX_ATTEMPTS_PER_PROVIDER",
    "quota_policies": "AI_QUOTA_POLICIES",
    "low_confidence_threshold": "AI_LOW_CONFIDENCE_THRESHOLD",
    "idempotency_window_seconds": "AI_IDEMPOTENCY_WINDOW_SECONDS",
    "provider_backoff": "AI_PROVIDER_BACKOFF",
    "max_donor_text_length": "AI_MAX_DONOR_TEXT_LENGTH",
    "max_image_bytes": "AI_MAX_IMAGE_BYTES",
    "history_default_limit": "AI_HISTORY_DEFAULT_LIMIT",
    "history_max_limit": "AI_HISTORY_MAX_LIMIT",
}
_JSON_POLICY_FIELDS = {
    "provider_chains",
    "per_provider_timeout_ms",
    "quota_policies",
    "provider_backoff",
}


def _is_http_url(value: str, schemes: tuple[str, ...]) -> bool:
    parsed = urlparse(value)
    return parsed.scheme in schemes and bool(parsed.hostname)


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

    # Technical settings. Unset is allowed; a set but invalid value refuses startup.
    database_schema: Literal["ai"] = "ai"
    database_role: Literal["ai_rt"] = "ai_rt"
    # Runtime URL for role ai_rt. May carry a password, so it is a secret and never logged.
    database_url: SecretStr | None = None
    auth_jwks_url: str | None = None
    auth_issuer: str | None = Field(default=None, min_length=1)
    auth_audience: str | None = Field(default=None, min_length=1)

    policy: AiPolicyConfig = AiPolicyConfig()

    @field_validator("database_url")
    @classmethod
    def _database_url_valid(cls, value: SecretStr | None) -> SecretStr | None:
        if value is not None:
            parsed = urlparse(value.get_secret_value())
            if parsed.scheme not in ("postgresql", "postgres") or not parsed.hostname:
                raise ValueError("database_url must be a postgresql:// URL with a host")
            if parsed.username not in (None, "", "ai_rt"):
                raise ValueError("database_url must use the ai_rt runtime role")
        return value

    @field_validator("auth_jwks_url")
    @classmethod
    def _jwks_url_valid(cls, value: str | None) -> str | None:
        if value is not None and not _is_http_url(value, ("https", "http")):
            raise ValueError("auth_jwks_url must be an http(s) URL")
        return value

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
            "database_url": "AI_DATABASE_URL",
            "auth_jwks_url": "AUTH_JWKS_URL",
            "auth_issuer": "AUTH_ISSUER",
            "auth_audience": "AUTH_AUDIENCE",
        }
        values: dict[str, Any] = {
            field: source[name] for field, name in mapping.items() if name in source
        }
        # Blank placeholders for the new technical settings mean "unset".
        for field in ("database_url", "auth_jwks_url", "auth_issuer", "auth_audience"):
            if values.get(field) == "":
                del values[field]
        values["policy"] = cls._policy_from_env(source)
        return cls.model_validate(values)

    @staticmethod
    def _policy_from_env(source: Mapping[str, str]) -> dict[str, Any]:
        policy: dict[str, Any] = {}
        for field, name in POLICY_ENV_VARS.items():
            raw = source.get(name, "").strip()
            if raw == "":
                continue  # unset policy value stays None, never blocks startup
            policy[field] = json.loads(raw) if field in _JSON_POLICY_FIELDS else raw
        return policy
