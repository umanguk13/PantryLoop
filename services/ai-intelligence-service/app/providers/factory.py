"""Provider selection from settings.

No real provider exists yet (OD-01 and OD-04 are not approved). Every chain is built from
StubProvider only. Timeout and retry values come from AiPolicyConfig and are never defaulted
here: an unset value fails closed with POLICY_NOT_CONFIGURED (FR-052).
"""

from __future__ import annotations

from dataclasses import dataclass

from app.core.config import Settings
from app.core.errors import policy_not_configured
from app.providers.base import AiProvider
from app.providers.stub import StubProvider
from app.schemas.analysis import AnalysisOperation


@dataclass(frozen=True)
class ProviderChainPlan:
    """Inputs for `run_chain` that come from configuration. Backoff is not included because
    its values are not decided (OD-04)."""

    operation: AnalysisOperation
    providers: tuple[AiProvider, ...]
    timeout_ms: int
    max_attempts_per_provider: int


def create_provider(settings: Settings) -> AiProvider:
    # AI_PROVIDER is restricted to "stub" in the skeleton. Real providers extend this.
    return StubProvider()


def _known_provider(name: str) -> AiProvider | None:
    """Map a configured provider name to an implementation. Only the stub exists."""
    if name == StubProvider.name:
        return StubProvider()
    return None


def create_provider_chain(
    settings: Settings,
    operation: AnalysisOperation,
    *,
    require_real: bool = False,
) -> ProviderChainPlan:
    """Build the provider chain plan for one operation.

    With `require_real=False` (the default) the chain holds only StubProvider.
    With `require_real=True` the caller needs the configured chain, so `provider_chains` must
    have an entry for the operation and every name in it must be a known provider. Otherwise
    this raises POLICY_NOT_CONFIGURED. Raises the same error when the timeout for any
    provider in the chain or the attempt limit is unset.
    """
    policy = settings.policy

    providers: tuple[AiProvider, ...]
    if require_real:
        configured = (
            None if policy.provider_chains is None else policy.provider_chains.get(operation)
        )
        if not configured:
            raise policy_not_configured()
        resolved = [_known_provider(name) for name in configured]
        known = tuple(p for p in resolved if p is not None)
        if len(known) != len(resolved):
            raise policy_not_configured()
        providers = known
    else:
        providers = (StubProvider(),)

    timeouts = policy.per_provider_timeout_ms
    attempts = policy.max_attempts_per_provider
    if timeouts is None or attempts is None:
        raise policy_not_configured()
    chain_timeouts = [timeouts.get(p.name) for p in providers]
    if any(t is None for t in chain_timeouts):
        raise policy_not_configured()

    # A single timeout applies to run_chain; use the largest so no provider is cut short.
    timeout_ms = max(t for t in chain_timeouts if t is not None)
    return ProviderChainPlan(
        operation=operation,
        providers=providers,
        timeout_ms=timeout_ms,
        max_attempts_per_provider=attempts,
    )
