"""Property test for the quota gate.

Property 9: quota enforcement matches the configured limit exactly, and an unconfigured quota
always fails closed.

**Validates: Requirements FR-050, FR-051, FR-052, FR-053**
"""

from __future__ import annotations

import asyncio
from collections import Counter

import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.core.config import QuotaPolicy
from app.schemas.analysis import AnalysisOperation
from app.services.quota import InMemoryQuotaGate

IMG: AnalysisOperation = "IMAGE_FOOD_ANALYSIS"
NAME: AnalysisOperation = "NAME_CATEGORY_SUGGESTION"

LIMITS = st.integers(min_value=1, max_value=20)
WINDOWS = st.integers(min_value=1, max_value=3600)
ORGS = st.sampled_from(["org-a", "org-b", "org-c"])
OPS = st.sampled_from([IMG, NAME])
CALLS = st.lists(st.tuples(ORGS, OPS), max_size=80)


class FixedClock:
    """Constant clock so every call falls inside one window."""

    def __init__(self, now: float) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


@given(limit=LIMITS, window=WINDOWS, calls=CALLS, start=st.integers(0, 10**6))
def test_allowed_count_per_key_is_exactly_min_calls_and_limit(
    limit: int, window: int, calls: list[tuple[str, AnalysisOperation]], start: int
) -> None:
    # Start the clock at a window boundary so the whole sequence stays in one window.
    clock = FixedClock(float((start // window) * window))
    policy = QuotaPolicy(limit=limit, window_seconds=window)
    gate = InMemoryQuotaGate({IMG: policy, NAME: policy}, clock=clock)

    async def run() -> list[bool]:
        return [(await gate.check_and_increment(org, op)).allowed for org, op in calls]

    outcomes = asyncio.run(run())

    totals = Counter(calls)
    allowed = Counter(call for call, ok in zip(calls, outcomes, strict=True) if ok)
    for key, total in totals.items():
        assert allowed[key] == min(total, limit)

    # The first N calls per key are the allowed ones; every later call is denied.
    seen: Counter[tuple[str, AnalysisOperation]] = Counter()
    for call, ok in zip(calls, outcomes, strict=True):
        seen[call] += 1
        assert ok == (seen[call] <= limit)


@given(limit=LIMITS, window=WINDOWS, extra=st.integers(min_value=0, max_value=30))
def test_concurrent_calls_allow_exactly_min_calls_and_limit(
    limit: int, window: int, extra: int
) -> None:
    calls = limit + extra
    clock = FixedClock(float(window * 5))
    gate = InMemoryQuotaGate({IMG: QuotaPolicy(limit=limit, window_seconds=window)}, clock=clock)

    async def run() -> int:
        results = await asyncio.gather(
            *(gate.check_and_increment("org-a", IMG) for _ in range(calls))
        )
        return sum(r.allowed for r in results)

    assert asyncio.run(run()) == min(calls, limit)


@given(
    limit=LIMITS,
    window=WINDOWS,
    org=ORGS,
    calls=st.integers(min_value=0, max_value=10),
)
def test_unconfigured_operation_always_fails_closed(
    limit: int, window: int, org: str, calls: int
) -> None:
    # Only IMG is configured. NAME must never be allowed, regardless of load or other usage.
    gate = InMemoryQuotaGate(
        {IMG: QuotaPolicy(limit=limit, window_seconds=window)}, clock=FixedClock(1000.0)
    )

    async def run() -> None:
        for _ in range(calls):
            await gate.check_and_increment(org, IMG)
        with pytest.raises(LookupError):
            await gate.check_and_increment(org, NAME)

    asyncio.run(run())


@given(org=ORGS, op=OPS)
def test_empty_policy_set_fails_closed_for_every_operation(org: str, op: AnalysisOperation) -> None:
    gate = InMemoryQuotaGate({}, clock=FixedClock(1000.0))

    async def run() -> None:
        with pytest.raises(LookupError):
            await gate.check_and_increment(org, op)

    asyncio.run(run())
