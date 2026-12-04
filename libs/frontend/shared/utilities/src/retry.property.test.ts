// Feature: pl-001-frontend-foundation, Property 7: Retry decisions depend only on method, status and attempt count
// **Validates: Requirements 20.3, 20.4**
import { assertProperty, fc } from "@pantryloop/frontend-test-tools/property";
import { expect, test } from "vitest";
import { decideRetry } from "./retry.ts";
import type { RetryOutcome, RetryPolicy } from "./retry.ts";

const policyArb: fc.Arbitrary<RetryPolicy> = fc.record({
  maxAttempts: fc.integer({ min: 0, max: 10 }),
  baseDelayMs: fc.integer({ min: 0, max: 2000 }),
  maxDelayMs: fc.integer({ min: 0, max: 60_000 }),
  maxRetryAfterMs: fc.integer({ min: 0, max: 120_000 }),
});

const methodArb = fc.constantFrom(
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
);

const retryAfterArb = fc.option(fc.integer({ min: 0, max: 100_000 }), {
  nil: undefined,
});

const outcomeArb: fc.Arbitrary<RetryOutcome> = fc.oneof(
  fc.constant<RetryOutcome>({ kind: "network-failure" }),
  fc.record({
    kind: fc.constant("status" as const),
    status: fc.oneof(
      fc.constantFrom(200, 301, 400, 401, 403, 404, 429, 500, 502, 503, 504),
      fc.integer({ min: 100, max: 599 }),
    ),
    retryAfterSeconds: retryAfterArb,
  }),
);

const attemptArb = fc.integer({ min: 0, max: 12 });
const randomArb = fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true });

function shouldRetry(
  method: string,
  outcome: RetryOutcome,
  attempt: number,
  policy: RetryPolicy,
): boolean {
  const idempotent = method === "GET" || method === "HEAD";
  const retryable =
    outcome.kind === "network-failure" ||
    [429, 502, 503, 504].includes(outcome.status);
  return idempotent && retryable && attempt < policy.maxAttempts;
}

test("retries if and only if GET/HEAD, network failure or 429/502/503/504, and attempt below bound", () => {
  assertProperty(
    fc.property(
      methodArb,
      outcomeArb,
      attemptArb,
      policyArb,
      randomArb,
      (method, outcome, attempt, policy, r) => {
        const decision = decideRetry({
          method,
          outcome,
          attempt,
          policy,
          random: () => r,
        });
        expect(decision.retry).toBe(
          shouldRetry(method, outcome, attempt, policy),
        );
      },
    ),
  );
});

test("the retry flag does not depend on the random source or on Retry-After", () => {
  assertProperty(
    fc.property(
      methodArb,
      outcomeArb,
      attemptArb,
      policyArb,
      randomArb,
      randomArb,
      (method, outcome, attempt, policy, r1, r2) => {
        const a = decideRetry({
          method,
          outcome,
          attempt,
          policy,
          random: () => r1,
        });
        const b = decideRetry({
          method,
          outcome,
          attempt,
          policy,
          random: () => r2,
        });
        const stripped: RetryOutcome =
          outcome.kind === "status"
            ? { kind: "status", status: outcome.status }
            : outcome;
        const c = decideRetry({
          method,
          outcome: stripped,
          attempt,
          policy,
          random: () => r1,
        });
        expect(a.retry).toBe(b.retry);
        expect(a.retry).toBe(c.retry);
      },
    ),
  );
});

test("Retry-After on a 429 sets a wait of at least the value, capped at the configured maximum", () => {
  assertProperty(
    fc.property(
      fc.constantFrom("GET", "HEAD"),
      fc.integer({ min: 0, max: 100_000 }),
      policyArb.filter((p) => p.maxAttempts > 0),
      randomArb,
      (method, seconds, policy, r) => {
        const decision = decideRetry({
          method,
          outcome: { kind: "status", status: 429, retryAfterSeconds: seconds },
          attempt: 0,
          policy,
          random: () => r,
        });
        expect(decision.retry).toBe(true);
        if (decision.retry) {
          expect(decision.delayMs).toBeGreaterThanOrEqual(
            Math.min(seconds * 1000, policy.maxRetryAfterMs),
          );
        }
      },
    ),
  );
});
