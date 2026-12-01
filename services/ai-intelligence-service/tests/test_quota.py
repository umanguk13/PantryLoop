"""Quota gate tests (FR-050 to FR-053, FS-009, FS-010, AC-008, AC-015)."""

from __future__ import annotations

import asyncio

import pytest

from app.core.config import QuotaPolicy
from app.schemas.analysis import AnalysisOperation
from app.services.quota import InMemoryQuotaGate

IMG: AnalysisOperation = "IMAGE_FOOD_ANALYSIS"
NAME: AnalysisOperation = "NAME_CATEGORY_SUGGESTION"


class FakeClock:
    def __init__(self, now: float) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def _gate(clock: FakeClock, limit: int = 3, window: int = 60) -> InMemoryQuotaGate:
    policy = QuotaPolicy(limit=limit, window_seconds=window)
    return InMemoryQuotaGate({IMG: policy, NAME: policy}, clock=clock)


def test_exactly_n_allowed_then_denied_at_limit() -> None:
    clock = FakeClock(1000.0)
    gate = _gate(clock, limit=3)

    async def run() -> None:
        for _ in range(3):
            decision = await gate.check_and_increment("org-1", IMG)
            assert decision.allowed
            assert decision.retry_after_seconds is None
        denied = await gate.check_and_increment("org-1", IMG)
        assert not denied.allowed
        # A denied call must not consume or corrupt the count.
        again = await gate.check_and_increment("org-1", IMG)
        assert not again.allowed

    asyncio.run(run())


def test_concurrent_calls_at_boundary_resolve_to_exactly_n_allowed() -> None:
    clock = FakeClock(1000.0)
    gate = _gate(clock, limit=5)

    async def run() -> None:
        # Fill to N-1, then race the Nth and N+1th call.
        for _ in range(4):
            assert (await gate.check_and_increment("org-1", IMG)).allowed
        results = await asyncio.gather(
            gate.check_and_increment("org-1", IMG),
            gate.check_and_increment("org-1", IMG),
        )
        assert sum(r.allowed for r in results) == 1
        assert sum(not r.allowed for r in results) == 1

    asyncio.run(run())


def test_many_concurrent_calls_allow_exactly_limit() -> None:
    clock = FakeClock(1000.0)
    gate = _gate(clock, limit=4)

    async def run() -> None:
        results = await asyncio.gather(*(gate.check_and_increment("org-1", IMG) for _ in range(25)))
        assert sum(r.allowed for r in results) == 4

    asyncio.run(run())


def test_window_rollover_resets_count() -> None:
    clock = FakeClock(1000.0)  # window 960..1020
    gate = _gate(clock, limit=2)

    async def run() -> None:
        assert (await gate.check_and_increment("org-1", IMG)).allowed
        assert (await gate.check_and_increment("org-1", IMG)).allowed
        assert not (await gate.check_and_increment("org-1", IMG)).allowed
        clock.now = 1019.0  # still the same window
        assert not (await gate.check_and_increment("org-1", IMG)).allowed
        clock.now = 1020.0  # new window starts exactly here
        assert (await gate.check_and_increment("org-1", IMG)).allowed
        assert (await gate.check_and_increment("org-1", IMG)).allowed
        assert not (await gate.check_and_increment("org-1", IMG)).allowed

    asyncio.run(run())


def test_isolated_per_organization() -> None:
    clock = FakeClock(1000.0)
    gate = _gate(clock, limit=1)

    async def run() -> None:
        assert (await gate.check_and_increment("org-1", IMG)).allowed
        assert not (await gate.check_and_increment("org-1", IMG)).allowed
        assert (await gate.check_and_increment("org-2", IMG)).allowed

    asyncio.run(run())


def test_isolated_per_operation() -> None:
    clock = FakeClock(1000.0)
    gate = _gate(clock, limit=1)

    async def run() -> None:
        assert (await gate.check_and_increment("org-1", IMG)).allowed
        assert not (await gate.check_and_increment("org-1", IMG)).allowed
        assert (await gate.check_and_increment("org-1", NAME)).allowed

    asyncio.run(run())


@pytest.mark.parametrize(
    ("now", "expected"),
    [
        (1000.0, 20),  # window 960..1020
        (960.0, 60),  # start of window
        (1019.0, 1),
        (1019.2, 1),  # fractional remainder rounds up, never 0
    ],
)
def test_retry_after_is_seconds_until_window_end(now: float, expected: int) -> None:
    clock = FakeClock(now)
    gate = _gate(clock, limit=1)

    async def run() -> None:
        assert (await gate.check_and_increment("org-1", IMG)).allowed
        denied = await gate.check_and_increment("org-1", IMG)
        assert not denied.allowed
        assert denied.retry_after_seconds == expected

    asyncio.run(run())


def test_unconfigured_operation_fails_closed() -> None:
    clock = FakeClock(1000.0)
    gate = InMemoryQuotaGate({IMG: QuotaPolicy(limit=1, window_seconds=60)}, clock=clock)

    async def run() -> None:
        with pytest.raises(LookupError):
            await gate.check_and_increment("org-1", NAME)

    asyncio.run(run())
