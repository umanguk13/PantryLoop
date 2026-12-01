"""Provider chain: ordered providers, bounded retry, immediate advance on non-retriable failure.

No FastAPI or SQL imports. The `call` callback is the only place a provider call happens.
Errors raised from here carry only a stable code, never provider output or messages.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Literal

from app.providers.base import AiProvider, ProviderError, ProviderTimeoutError
from app.schemas.analysis import ModelMetadata
from app.schemas.suggestion import DescriptionSuggestion, ListingSuggestion

Outcome = Literal["success", "timeout", "retriable_error", "non_retriable_error"]
Suggestion = ListingSuggestion | DescriptionSuggestion


class ProviderRateLimitedError(ProviderError):
    """Provider reported a rate limit. Retriable."""

    code = "AI_PROVIDER_RATE_LIMITED"


class ProviderConnectionError(ProviderError):
    """Connection to the provider failed. Retriable."""

    code = "AI_PROVIDER_CONNECTION_FAILED"


class ProviderAuthError(ProviderError):
    """Provider rejected our credentials. Not retriable."""

    code = "AI_PROVIDER_AUTH_FAILED"


class ProviderRequestRejectedError(ProviderError):
    """Provider rejected the request as malformed. Not retriable."""

    code = "AI_PROVIDER_REQUEST_REJECTED"


class ProviderContentRefusedError(ProviderError):
    """Provider refused on content policy. Not retriable."""

    code = "AI_PROVIDER_CONTENT_REFUSED"


_NON_RETRIABLE: tuple[type[ProviderError], ...] = (
    ProviderAuthError,
    ProviderRequestRejectedError,
    ProviderContentRefusedError,
)


@dataclass(frozen=True)
class ProviderAttempt:
    provider_name: str
    outcome: Outcome


@dataclass(frozen=True)
class ChainResult:
    suggestion: Suggestion
    model_metadata: ModelMetadata
    attempts: tuple[ProviderAttempt, ...]


@dataclass(frozen=True)
class BackoffPolicy:
    """Exponential backoff. Values are supplied by configuration, not defaulted here."""

    base_delay_ms: int
    factor: float
    max_delay_ms: int

    def delay_seconds(self, retry_number: int) -> float:
        """Delay before retry number `retry_number` (1 = first retry)."""
        delay_ms = min(self.base_delay_ms * (self.factor ** (retry_number - 1)), self.max_delay_ms)
        return max(delay_ms, 0) / 1000


class ChainExhausted(ProviderError):  # noqa: N818 - name fixed by design.md
    """Every provider failed. Message is the stable code only."""

    code = "AI_PROVIDER_UNAVAILABLE"

    def __init__(self, attempts: tuple[ProviderAttempt, ...] = ()) -> None:
        super().__init__(self.code)
        self.attempts = attempts


def _classify(exc: ProviderError) -> Outcome:
    if isinstance(exc, ProviderTimeoutError):
        return "timeout"
    if isinstance(exc, _NON_RETRIABLE):
        return "non_retriable_error"
    return "retriable_error"


async def _timed(
    provider: AiProvider,
    call: Callable[[AiProvider], Awaitable[Suggestion]],
    timeout_ms: int,
) -> Suggestion:
    """Same contract as providers.base.call_with_timeout, for an arbitrary call callback.

    call_with_timeout is bound to suggest_listing, so it cannot run the operation-specific
    callback. Any failure becomes a stable ProviderError.
    """
    try:
        async with asyncio.timeout(timeout_ms / 1000):
            return await call(provider)
    except TimeoutError as exc:
        raise ProviderTimeoutError(ProviderTimeoutError.code) from exc
    except ProviderError:
        raise
    except Exception as exc:
        raise ProviderError(ProviderError.code) from exc


def _metadata(provider: AiProvider) -> ModelMetadata:
    model = getattr(provider, "model_name", None)
    version = getattr(provider, "model_version", None)
    return ModelMetadata(
        provider=provider.name,
        model=model if isinstance(model, str) and model else "unspecified",
        model_version=version if isinstance(version, str) and version else "unspecified",
    )


async def run_chain(
    providers: Sequence[AiProvider],
    call: Callable[[AiProvider], Awaitable[Suggestion]],
    *,
    timeout_ms: int,
    max_attempts_per_provider: int,
    backoff: BackoffPolicy,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> ChainResult:
    """Try each provider in order and return the first success.

    Retriable outcomes (timeout, connection failure, rate limit, unclassified failure) are
    retried up to max_attempts_per_provider with backoff. Non-retriable outcomes advance
    immediately. Raises ChainExhausted only after every provider has been tried.
    """
    attempts: list[ProviderAttempt] = []
    limit = max(max_attempts_per_provider, 1)
    for provider in providers:
        for attempt_number in range(1, limit + 1):
            try:
                suggestion = await _timed(provider, call, timeout_ms)
            except ProviderError as exc:
                outcome = _classify(exc)
                attempts.append(ProviderAttempt(provider.name, outcome))
                if outcome == "non_retriable_error":
                    break
                if attempt_number < limit:
                    await sleep(backoff.delay_seconds(attempt_number))
                continue
            attempts.append(ProviderAttempt(provider.name, "success"))
            return ChainResult(suggestion, _metadata(provider), tuple(attempts))
    raise ChainExhausted(tuple(attempts))
