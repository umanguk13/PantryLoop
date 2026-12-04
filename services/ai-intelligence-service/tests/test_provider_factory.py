"""Provider chain factory: stub-only chains and fail-closed policy handling (FR-020, FR-052)."""

from __future__ import annotations

from typing import get_args

import pytest

from app.core.config import AiPolicyConfig, Settings
from app.core.errors import AppError
from app.providers.factory import create_provider_chain
from app.providers.stub import StubProvider
from app.schemas.analysis import AnalysisOperation

OPERATIONS: tuple[AnalysisOperation, ...] = get_args(AnalysisOperation)


def _settings(**policy: object) -> Settings:
    return Settings(policy=AiPolicyConfig(**policy))  # type: ignore[arg-type]


def _full_timing() -> dict[str, object]:
    return {"per_provider_timeout_ms": {"stub": 1500}, "max_attempts_per_provider": 2}


@pytest.mark.parametrize("operation", OPERATIONS)
def test_default_chain_is_stub_only_with_configured_values(operation: AnalysisOperation) -> None:
    plan = create_provider_chain(_settings(**_full_timing()), operation)
    assert len(plan.providers) == 1
    assert isinstance(plan.providers[0], StubProvider)
    assert plan.timeout_ms == 1500
    assert plan.max_attempts_per_provider == 2
    assert plan.operation == operation


@pytest.mark.parametrize("operation", OPERATIONS)
def test_unset_timing_fails_closed(operation: AnalysisOperation) -> None:
    with pytest.raises(AppError) as exc:
        create_provider_chain(Settings(), operation)
    assert exc.value.code == "POLICY_NOT_CONFIGURED"
    assert exc.value.status_code == 503


def test_missing_attempts_or_stub_timeout_fails_closed() -> None:
    only_timeout = _settings(per_provider_timeout_ms={"stub": 1000})
    only_attempts = _settings(max_attempts_per_provider=1)
    other_timeout = _settings(per_provider_timeout_ms={"other": 1000}, max_attempts_per_provider=1)
    for settings in (only_timeout, only_attempts, other_timeout):
        with pytest.raises(AppError) as exc:
            create_provider_chain(settings, "IMAGE_FOOD_ANALYSIS")
        assert exc.value.code == "POLICY_NOT_CONFIGURED"


@pytest.mark.parametrize("operation", OPERATIONS)
def test_real_chain_unset_reports_policy_not_configured(operation: AnalysisOperation) -> None:
    with pytest.raises(AppError) as exc:
        create_provider_chain(_settings(**_full_timing()), operation, require_real=True)
    assert exc.value.code == "POLICY_NOT_CONFIGURED"
    assert exc.value.status_code == 503


def test_real_chain_unset_for_one_operation_only_affects_that_operation() -> None:
    settings = _settings(provider_chains={"IMAGE_FOOD_ANALYSIS": ("stub",)}, **_full_timing())
    plan = create_provider_chain(settings, "IMAGE_FOOD_ANALYSIS", require_real=True)
    assert [p.name for p in plan.providers] == ["stub"]
    with pytest.raises(AppError) as exc:
        create_provider_chain(settings, "NAME_CATEGORY_SUGGESTION", require_real=True)
    assert exc.value.code == "POLICY_NOT_CONFIGURED"


def test_real_chain_with_unknown_provider_name_fails_closed() -> None:
    settings = _settings(
        provider_chains={"IMAGE_FOOD_ANALYSIS": ("stub", "some-real-model")},
        per_provider_timeout_ms={"stub": 1000, "some-real-model": 1000},
        max_attempts_per_provider=1,
    )
    with pytest.raises(AppError) as exc:
        create_provider_chain(settings, "IMAGE_FOOD_ANALYSIS", require_real=True)
    assert exc.value.code == "POLICY_NOT_CONFIGURED"
