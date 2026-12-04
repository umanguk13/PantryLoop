"""Quota gate (FR-050 to FR-053).

Counts are this service's own accounting. No Gateway counter or header is read (FR-053).
The orchestrator handles an unset policy (POLICY_NOT_CONFIGURED) before calling the port.
"""

from __future__ import annotations

import asyncio
import math
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Protocol

from app.core.config import QuotaPolicy
from app.schemas.analysis import AnalysisOperation

Clock = Callable[[], float]


@dataclass(frozen=True)
class QuotaDecision:
    allowed: bool
    retry_after_seconds: int | None


class QuotaPort(Protocol):
    async def check_and_increment(
        self, organization_id: str, operation: AnalysisOperation
    ) -> QuotaDecision: ...


class InMemoryQuotaGate:
    """Fixed-window counter keyed by (organizationId, operation, windowStart).

    In-process only: it does not survive a restart or span instances (design risk note).
    """

    def __init__(
        self,
        policies: Mapping[AnalysisOperation, QuotaPolicy],
        clock: Clock = time.time,
    ) -> None:
        self._policies = dict(policies)
        self._clock = clock
        self._lock = asyncio.Lock()
        self._counts: dict[tuple[str, str, int], int] = {}
        self._window_ends: dict[tuple[str, str, int], int] = {}

    async def check_and_increment(
        self, organization_id: str, operation: AnalysisOperation
    ) -> QuotaDecision:
        policy = self._policies.get(operation)
        if policy is None:
            # Fail closed. The orchestrator is expected to short-circuit before this point.
            raise LookupError(f"no quota policy configured for {operation}")

        async with self._lock:
            now = self._clock()
            window = policy.window_seconds
            window_start = int(now // window) * window
            self._evict_stale(now)
            key = (organization_id, operation, window_start)
            count = self._counts.get(key, 0)
            if count >= policy.limit:
                retry_after = max(1, math.ceil(window_start + window - now))
                return QuotaDecision(allowed=False, retry_after_seconds=retry_after)
            self._counts[key] = count + 1
            self._window_ends[key] = window_start + window
            return QuotaDecision(allowed=True, retry_after_seconds=None)

    def _evict_stale(self, now: float) -> None:
        """Drop counters for windows that have ended, so memory stays bounded."""
        stale = [key for key, end in self._window_ends.items() if end <= now]
        for key in stale:
            del self._window_ends[key]
            del self._counts[key]
