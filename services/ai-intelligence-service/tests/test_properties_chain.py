"""Property tests for the provider chain (Properties 3, 4, 5).

Validates: FR-021 to FR-026, FR-030, FR-031. Scripted fake providers and an injected sleep
keep every example instant.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable, Sequence

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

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

ErrorFactory = Callable[[str], ProviderError]

RETRIABLE: dict[str, ErrorFactory] = {
    "timeout": ProviderTimeoutError,
    "rate_limited": ProviderRateLimitedError,
    "connection": ProviderConnectionError,
}
NON_RETRIABLE: dict[str, ErrorFactory] = {
    "auth": ProviderAuthError,
    "rejected": ProviderRequestRejectedError,
    "refused": ProviderContentRefusedError,
}
FAILURES: dict[str, ErrorFactory] = {**RETRIABLE, **NON_RETRIABLE}
STEP_KINDS = ["success", *FAILURES]


class ScriptedProvider(AiProvider):
    """Fake Provider. Each call consumes the next scripted step."""

    def __init__(self, name: str, script: Sequence[str], message: str = "boom") -> None:
        self.name = name
        self.script = list(script)
        self.message = message
        self.calls = 0

    def next_suggestion(self) -> ListingSuggestion:
        step = self.script[self.calls]
        self.calls += 1
        if step != "success":
            raise FAILURES[step](self.message)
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


def _run(providers: Sequence[ScriptedProvider], sleeper: Sleeper, max_attempts: int) -> ChainResult:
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


@st.composite
def chain_scenarios(draw: st.DrawFn) -> tuple[int, list[list[str]]]:
    """max_attempts and one script of exactly max_attempts steps per provider."""
    max_attempts = draw(st.integers(min_value=1, max_value=4))
    count = draw(st.integers(min_value=0, max_value=4))
    step = st.sampled_from(STEP_KINDS)
    scripts = [
        draw(st.lists(step, min_size=max_attempts, max_size=max_attempts)) for _ in range(count)
    ]
    return max_attempts, scripts


def _expected_calls(script: Sequence[str], max_attempts: int) -> tuple[int, bool]:
    """Reference model: (calls made, succeeded) for one provider."""
    for index, step in enumerate(script[:max_attempts], start=1):
        if step == "success":
            return index, True
        if step in NON_RETRIABLE:
            return index, False
    return max_attempts, False


# Feature: pl-005-ai-intelligence, Property 3: The provider chain returns the first success in order
@settings(max_examples=200, deadline=None)
@given(scenario=chain_scenarios())
def test_property_3_first_success_in_order_and_metadata_names_it(
    scenario: tuple[int, list[list[str]]],
) -> None:
    """**Validates: Requirements FR-021, FR-026, FR-030, FR-031**"""
    max_attempts, scripts = scenario
    providers = [ScriptedProvider(f"p{i}", s) for i, s in enumerate(scripts)]
    expected_winner: int | None = None
    for i, script in enumerate(scripts):
        if _expected_calls(script, max_attempts)[1]:
            expected_winner = i
            break

    if expected_winner is None:
        with pytest.raises(ChainExhausted) as info:
            _run(providers, Sleeper(), max_attempts)
        assert info.value.code in {"AI_PROVIDER_UNAVAILABLE", "AI_PROVIDER_TIMEOUT"}
        assert all(a.outcome != "success" for a in info.value.attempts)
        return

    result = _run(providers, Sleeper(), max_attempts)
    winner = providers[expected_winner]
    assert result.model_metadata.provider == winner.name
    assert isinstance(result.suggestion, ListingSuggestion)
    assert result.suggestion.provider == winner.name
    assert result.attempts[-1].provider_name == winner.name
    assert result.attempts[-1].outcome == "success"
    # Providers after the winner are never called.
    assert all(p.calls == 0 for p in providers[expected_winner + 1 :])
    # Providers before the winner all failed.
    assert all(a.outcome != "success" for a in result.attempts[:-1])


# Feature: pl-005-ai-intelligence, Property 4: Retry and advancement follow classification
@settings(max_examples=200, deadline=None)
@given(scenario=chain_scenarios())
def test_property_4_retry_and_advancement_follow_classification(
    scenario: tuple[int, list[list[str]]],
) -> None:
    """**Validates: Requirements FR-022, FR-023, FR-024**"""
    max_attempts, scripts = scenario
    providers = [ScriptedProvider(f"p{i}", s) for i, s in enumerate(scripts)]
    sleeper = Sleeper()
    with contextlib.suppress(ChainExhausted):
        _run(providers, sleeper, max_attempts)

    expected_sleeps = 0
    for provider, script in zip(providers, scripts, strict=True):
        calls, succeeded = _expected_calls(script, max_attempts)
        assert provider.calls == calls
        assert provider.calls <= max_attempts
        # Sleeps happen only between retries of one provider, never after its last attempt.
        expected_sleeps += calls - 1
        if succeeded:
            break
        if script[calls - 1] not in NON_RETRIABLE:
            assert calls == max_attempts
    assert len(sleeper.delays) == expected_sleeps
    assert all(0 <= d <= BACKOFF.max_delay_ms / 1000 for d in sleeper.delays)


class _ListHandler(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(self.format(record))


SECRET_TEXT = st.one_of(
    st.emails(),
    st.text(min_size=8, max_size=40),
    st.from_regex(r"sk-[A-Za-z0-9]{12,24}", fullmatch=True),
    st.from_regex(r"Bearer [A-Za-z0-9._-]{12,30}", fullmatch=True),
)


# Feature: pl-005-ai-intelligence, Property 5: Provider failures never leak raw error content
@settings(max_examples=200, deadline=None)
@given(
    secret=SECRET_TEXT,
    kinds=st.lists(st.sampled_from(sorted(FAILURES)), min_size=1, max_size=3),
    max_attempts=st.integers(min_value=1, max_value=3),
)
def test_property_5_failures_never_leak_raw_error_content(
    secret: str,
    kinds: list[str],
    max_attempts: int,
) -> None:
    """**Validates: Requirements FR-025, FR-026, FR-030**"""
    handler = _ListHandler()
    root = logging.getLogger()
    previous_level = root.level
    root.addHandler(handler)
    root.setLevel(logging.DEBUG)
    providers = [
        ScriptedProvider(f"p{i}", [kind] * max_attempts, message=secret)
        for i, kind in enumerate(kinds)
    ]
    try:
        with pytest.raises(ChainExhausted) as info:
            _run(providers, Sleeper(), max_attempts)
    finally:
        root.removeHandler(handler)
        root.setLevel(previous_level)
    exc = info.value
    assert exc.code in {"AI_PROVIDER_UNAVAILABLE", "AI_PROVIDER_TIMEOUT"}
    assert str(exc) == exc.code
    assert secret not in repr(exc)
    assert secret not in repr(exc.args)
    assert secret not in repr(exc.attempts)
    assert exc.__cause__ is None
    assert all(secret not in message for message in handler.messages)
