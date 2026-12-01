"""Unit tests for the provider chain (FR-021 to FR-026, FS-011, FS-012, AC-004, AC-005).

A scripted-outcome fake Provider drives each scenario. Sleep is injected, so nothing waits.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence

import pytest

from app.providers.base import AiProvider, ProviderError, ProviderTimeoutError
from app.providers.chain import (
    BackoffPolicy,
    ChainExhausted,
    ChainResult,
    ProviderAuthError,
    ProviderConnectionError,
    ProviderContentRefusedError,
    ProviderRateLimitedError,
    ProviderRequestRejectedError,
    run_chain,
)
from app.schemas.suggestion import (
    DescriptionRequest,
    DescriptionSuggestion,
    ImageAnalysisRequest,
    ListingSuggestion,
    NameCategoryRequest,
    SuggestionRequest,
)

BACKOFF = BackoffPolicy(base_delay_ms=10, factor=2.0, max_delay_ms=30)

Step = Exception | None


class ScriptedProvider(AiProvider):
    """Fake Provider. Each call pops the next scripted step: an exception to raise, or None."""

    def __init__(self, name: str, script: Sequence[Step], model: str | None = None) -> None:
        self.name = name
        self.script = list(script)
        self.calls = 0
        if model is not None:
            self.model_name = model
            self.model_version = "v1"

    def next_suggestion(self) -> ListingSuggestion:
        self.calls += 1
        step = self.script.pop(0)
        if step is not None:
            raise step
        return ListingSuggestion(
            items=[], overall_confidence=0.0, uncertainty="no_suggestion", provider=self.name
        )

    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion:
        return self.next_suggestion()

    async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion:
        return self.next_suggestion()

    async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion:
        return self.next_suggestion()

    async def generate_description(self, request: DescriptionRequest) -> DescriptionSuggestion:
        raise NotImplementedError

    async def is_ready(self) -> bool:
        return True


async def _call(provider: AiProvider) -> ListingSuggestion:
    assert isinstance(provider, ScriptedProvider)
    return provider.next_suggestion()


class Sleeper:
    def __init__(self) -> None:
        self.delays: list[float] = []

    async def __call__(self, seconds: float) -> None:
        self.delays.append(seconds)


def _run(
    providers: Sequence[ScriptedProvider],
    sleeper: Sleeper,
    max_attempts: int = 3,
) -> ChainResult:
    return asyncio.run(
        run_chain(
            providers,
            _call,
            timeout_ms=100,
            max_attempts_per_provider=max_attempts,
            backoff=BACKOFF,
            sleep=sleeper,
        )
    )


def test_first_success_in_order_skips_later_providers() -> None:
    a = ScriptedProvider("a", [None])
    b = ScriptedProvider("b", [None])
    sleeper = Sleeper()
    result = _run([a, b], sleeper)
    assert (a.calls, b.calls) == (1, 0)
    assert result.model_metadata.provider == "a"
    assert [(x.provider_name, x.outcome) for x in result.attempts] == [("a", "success")]
    assert sleeper.delays == []


def test_retriable_failures_retry_with_backoff_then_succeed() -> None:
    a = ScriptedProvider("a", [ProviderTimeoutError("x"), ProviderRateLimitedError("x"), None])
    sleeper = Sleeper()
    result = _run([a], sleeper)
    assert a.calls == 3
    assert [x.outcome for x in result.attempts] == ["timeout", "retriable_error", "success"]
    assert sleeper.delays == [0.01, 0.02]


def test_retriable_failure_exhausts_attempts_then_advances_to_next_provider() -> None:
    a = ScriptedProvider("a", [ProviderConnectionError("x"), ProviderConnectionError("x")])
    b = ScriptedProvider("b", [None])
    sleeper = Sleeper()
    result = _run([a, b], sleeper, max_attempts=2)
    assert (a.calls, b.calls) == (2, 1)
    assert result.model_metadata.provider == "b"
    assert sleeper.delays == [0.01]  # no sleep after the last attempt on a provider


@pytest.mark.parametrize(
    "error",
    [
        ProviderAuthError("x"),
        ProviderRequestRejectedError("x"),
        ProviderContentRefusedError("x"),
    ],
)
def test_non_retriable_failure_advances_immediately(error: ProviderError) -> None:
    a = ScriptedProvider("a", [error])
    b = ScriptedProvider("b", [None])
    sleeper = Sleeper()
    result = _run([a, b], sleeper)
    assert (a.calls, b.calls) == (1, 1)
    assert [x.outcome for x in result.attempts] == ["non_retriable_error", "success"]
    assert sleeper.delays == []


def test_full_exhaustion_raises_chain_exhausted_with_stable_code() -> None:
    a = ScriptedProvider("a", [ProviderTimeoutError("x")] * 2)
    b = ScriptedProvider("b", [ProviderAuthError("x")])
    sleeper = Sleeper()
    with pytest.raises(ChainExhausted) as info:
        _run([a, b], sleeper, max_attempts=2)
    assert info.value.code == "AI_PROVIDER_UNAVAILABLE"
    assert str(info.value) == "AI_PROVIDER_UNAVAILABLE"
    assert [(x.provider_name, x.outcome) for x in info.value.attempts] == [
        ("a", "timeout"),
        ("a", "timeout"),
        ("b", "non_retriable_error"),
    ]


def test_empty_chain_raises_chain_exhausted_without_attempts() -> None:
    with pytest.raises(ChainExhausted) as info:
        _run([], Sleeper())
    assert info.value.attempts == ()
    assert info.value.code == "AI_PROVIDER_UNAVAILABLE"


def test_model_metadata_names_the_provider_that_produced_the_result() -> None:
    a = ScriptedProvider("a", [ProviderAuthError("x")], model="model-a")
    b = ScriptedProvider("b", [None], model="model-b")
    result = _run([a, b], Sleeper())
    assert result.model_metadata.provider == "b"
    assert result.model_metadata.model == "model-b"
    assert result.model_metadata.model_version == "v1"
    assert isinstance(result.suggestion, ListingSuggestion)
    assert result.suggestion.provider == "b"


def test_model_metadata_falls_back_to_unspecified_when_provider_declares_none() -> None:
    result = _run([ScriptedProvider("a", [None])], Sleeper())
    assert result.model_metadata.model == "unspecified"
    assert result.model_metadata.model_version == "unspecified"


SECRETS = [
    "sk-live-ABC123SECRET",
    "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
    "postgres://user:hunter2@db.internal:5432/ai",
    "provider said: donor Asha at 12 MG Road wrote 'tomatoes'",
    "unicode secret \u0915\u0941\u0902\u091c\u0940-\U0001f511",
]


@pytest.mark.parametrize("secret", SECRETS)
@pytest.mark.parametrize(
    "make_error",
    [
        ProviderError,
        ProviderTimeoutError,
        ProviderRateLimitedError,
        ProviderConnectionError,
        ProviderAuthError,
        ProviderRequestRejectedError,
        ProviderContentRefusedError,
        lambda m: RuntimeError(m),
    ],
)
def test_error_never_leaks_secret_bearing_provider_message(
    secret: str, make_error: type[Exception]
) -> None:
    a = ScriptedProvider("a", [make_error(secret) for _ in range(2)])
    b = ScriptedProvider("b", [make_error(secret)])
    with pytest.raises(ChainExhausted) as info:
        _run([a, b], Sleeper(), max_attempts=2)
    exc = info.value
    assert secret not in str(exc)
    assert secret not in repr(exc)
    assert secret not in repr(exc.attempts)
    assert secret not in repr(exc.args)
    assert exc.__cause__ is None
    assert exc.code == "AI_PROVIDER_UNAVAILABLE"
