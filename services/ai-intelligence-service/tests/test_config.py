"""Startup validation for technical settings and fail-closed policy values (NFR-008)."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.config import POLICY_ENV_VARS, AiPolicyConfig, Settings

ENV_EXAMPLE = Path(__file__).resolve().parents[3] / ".env.example"


def test_empty_environment_starts_with_every_policy_value_unset() -> None:
    policy = Settings.from_env({}).policy
    assert policy.provider_chains is None
    assert policy.per_provider_timeout_ms is None
    assert policy.max_attempts_per_provider is None
    assert policy.quota_policies is None
    assert policy.low_confidence_threshold is None
    assert policy.idempotency_window_seconds is None


def test_engineering_defaults() -> None:
    policy = AiPolicyConfig()
    assert policy.max_donor_text_length == 4000
    assert policy.max_image_bytes == 8_388_608


def test_blank_placeholders_are_treated_as_unset() -> None:
    env = dict.fromkeys(POLICY_ENV_VARS.values(), "")
    env.update({"AI_DATABASE_URL": "", "AUTH_JWKS_URL": "", "AUTH_ISSUER": "", "AUTH_AUDIENCE": ""})
    settings = Settings.from_env(env)
    assert settings.policy == AiPolicyConfig()
    assert settings.database_url is None
    assert settings.auth_jwks_url is None


def test_valid_technical_values_are_accepted() -> None:
    settings = Settings.from_env(
        {
            "AI_DATABASE_URL": "postgresql://ai_rt:pw@localhost:5432/pantryloop",
            "AUTH_JWKS_URL": "https://example.test/.well-known/jwks.json",
            "AUTH_ISSUER": "https://example.test/auth/v1",
            "AUTH_AUDIENCE": "authenticated",
        }
    )
    assert settings.database_schema == "ai"
    assert settings.database_role == "ai_rt"
    assert settings.auth_audience == "authenticated"


@pytest.mark.parametrize(
    "env",
    [
        {"AI_DATABASE_URL": "mysql://ai_rt@localhost/db"},
        {"AI_DATABASE_URL": "postgresql://ai_mig:pw@localhost/db"},
        {"AI_DATABASE_URL": "not a url"},
        {"AUTH_JWKS_URL": "ftp://example.test/jwks"},
        {"AUTH_JWKS_URL": "nonsense"},
        {"PORT": "0"},
    ],
)
def test_invalid_technical_value_refuses_startup(env: dict[str, str]) -> None:
    with pytest.raises(ValidationError):
        Settings.from_env(env)


def test_database_url_password_is_not_in_repr() -> None:
    settings = Settings.from_env({"AI_DATABASE_URL": "postgresql://ai_rt:hunter2@localhost/db"})
    assert "hunter2" not in repr(settings)


def test_policy_values_parse_when_supplied() -> None:
    settings = Settings.from_env(
        {
            "AI_PROVIDER_CHAINS": '{"IMAGE_FOOD_ANALYSIS": ["a", "b"]}',
            "AI_PER_PROVIDER_TIMEOUT_MS": '{"a": 1000}',
            "AI_MAX_ATTEMPTS_PER_PROVIDER": "2",
            "AI_QUOTA_POLICIES": '{"IMAGE_FOOD_ANALYSIS": {"limit": 5, "window_seconds": 60}}',
            "AI_LOW_CONFIDENCE_THRESHOLD": "0.4",
            "AI_IDEMPOTENCY_WINDOW_SECONDS": "300",
        }
    )
    policy = settings.policy
    assert policy.provider_chains == {"IMAGE_FOOD_ANALYSIS": ("a", "b")}
    assert policy.max_attempts_per_provider == 2
    assert policy.low_confidence_threshold == 0.4


@pytest.mark.parametrize(
    "env",
    [
        {"AI_LOW_CONFIDENCE_THRESHOLD": "1.5"},
        {"AI_MAX_ATTEMPTS_PER_PROVIDER": "0"},
        {"AI_PER_PROVIDER_TIMEOUT_MS": '{"a": 0}'},
        {"AI_PROVIDER_CHAINS": '{"UNKNOWN_OP": ["a"]}'},
    ],
)
def test_malformed_supplied_policy_value_is_rejected(env: dict[str, str]) -> None:
    with pytest.raises(ValidationError):
        Settings.from_env(env)


def test_env_example_has_no_value_for_any_policy_variable() -> None:
    lines = ENV_EXAMPLE.read_text(encoding="utf-8").splitlines()
    for name in POLICY_ENV_VARS.values():
        if name in (
            "AI_MAX_DONOR_TEXT_LENGTH",
            "AI_MAX_IMAGE_BYTES",
            "AI_HISTORY_DEFAULT_LIMIT",
            "AI_HISTORY_MAX_LIMIT",
        ):
            continue  # engineering defaults, not policy
        matches = [ln for ln in lines if re.match(rf"^{name}=", ln)]
        assert matches, f"{name} placeholder missing from .env.example"
        assert all(ln == f"{name}=" for ln in matches), f"{name} must have no value"
