"""Readiness evaluation."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal

CheckState = Literal["up", "down"]


@dataclass(frozen=True)
class ReadinessCheck:
    name: str
    check: Callable[[], Awaitable[bool]]
    critical: bool = False


@dataclass(frozen=True)
class ReadinessResult:
    status: Literal["ok", "degraded", "fail"]
    checks: dict[str, CheckState]


async def _run(check: ReadinessCheck, timeout_s: float) -> CheckState:
    try:
        async with asyncio.timeout(timeout_s):
            return "up" if await check.check() else "down"
    except Exception:
        return "down"


async def evaluate_readiness(
    checks: list[ReadinessCheck], *, shutting_down: bool, timeout_s: float = 0.5
) -> ReadinessResult:
    states = await asyncio.gather(*(_run(c, timeout_s) for c in checks))
    results: dict[str, CheckState] = {c.name: s for c, s in zip(checks, states, strict=True)}
    critical_down = any(s == "down" for c, s in zip(checks, states, strict=True) if c.critical)
    optional_down = any(s == "down" for c, s in zip(checks, states, strict=True) if not c.critical)
    if shutting_down or critical_down:
        return ReadinessResult("fail", results)
    return ReadinessResult("degraded" if optional_down else "ok", results)
