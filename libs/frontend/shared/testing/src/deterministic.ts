/** Deterministic time and identifiers for tests (Requirement 30.2). */

export interface FakeClock {
  /** Current time, epoch milliseconds. */
  now(): number;
  /** Current time as an ISO 8601 UTC string. */
  nowIso(): string;
  advance(ms: number): number;
  set(epochMs: number): void;
}

/** 2025-01-01T00:00:00.000Z. A fixed, arbitrary start so tests never read the real clock. */
export const FAKE_CLOCK_START = Date.UTC(2025, 0, 1);

export function createFakeClock(
  startEpochMs: number = FAKE_CLOCK_START,
): FakeClock {
  let current = startEpochMs;
  return {
    now: () => current,
    nowIso: () => new Date(current).toISOString(),
    advance(ms: number): number {
      if (!Number.isFinite(ms) || ms < 0)
        throw new RangeError("advance requires ms >= 0");
      current += ms;
      return current;
    },
    set(epochMs: number): void {
      current = epochMs;
    },
  };
}

export interface IdGenerator {
  /** Next identifier. The same construction order always yields the same sequence. */
  next(): string;
  reset(): void;
}

/** Produces UUID-shaped ids: `00000000-0000-4000-8000-000000000001`, then `...0002`, and so on. */
export function createIdGenerator(start = 1): IdGenerator {
  let counter = start;
  return {
    next(): string {
      const tail = counter.toString(16).padStart(12, "0");
      counter += 1;
      return `00000000-0000-4000-8000-${tail}`;
    },
    reset(): void {
      counter = start;
    },
  };
}
