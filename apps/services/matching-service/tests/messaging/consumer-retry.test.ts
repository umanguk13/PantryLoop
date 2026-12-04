// PL-006 task 7.3: bounded retry wrapper (EVT-005, FS-014). No broker or database.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DEFAULT_CONSUMER_RETRY_POLICY,
  EventSchemaInvalidError,
  NonRetryableEventError,
  withBoundedRetry,
} from "../../src/messaging/consumer-retry.ts";

describe("withBoundedRetry", () => {
  test("defaults match the PL-000 consumer mechanism (3 attempts, 200 ms base)", () => {
    assert.deepEqual(DEFAULT_CONSUMER_RETRY_POLICY, {
      maxAttempts: 3,
      baseDelayMs: 200,
    });
  });

  test("retries a failing handler with doubling backoff, then rethrows after the limit", async () => {
    const delays: number[] = [];
    let calls = 0;
    const handler = withBoundedRetry(
      () => {
        calls += 1;
        return Promise.reject(new Error("db down"));
      },
      {
        policy: { maxAttempts: 4, baseDelayMs: 10 },
        sleep: (ms) => {
          delays.push(ms);
          return Promise.resolve();
        },
      },
    );
    await assert.rejects(handler(), /db down/);
    assert.equal(calls, 4);
    assert.deepEqual(delays, [10, 20, 40]);
  });

  test("stops retrying at the first success", async () => {
    let calls = 0;
    const handler = withBoundedRetry(
      () => {
        calls += 1;
        return calls < 2
          ? Promise.reject(new Error("once"))
          : Promise.resolve();
      },
      {
        policy: { maxAttempts: 5, baseDelayMs: 1 },
        sleep: () => Promise.resolve(),
      },
    );
    await handler();
    assert.equal(calls, 2);
  });

  test("a schema-invalid event is rethrown at once without a retry", async () => {
    let calls = 0;
    let slept = 0;
    const handler = withBoundedRetry(
      () => {
        calls += 1;
        return Promise.reject(
          new EventSchemaInvalidError("DonationPaused", ["/x required"]),
        );
      },
      {
        sleep: () => {
          slept += 1;
          return Promise.resolve();
        },
      },
    );
    await assert.rejects(handler(), NonRetryableEventError);
    assert.equal(calls, 1);
    assert.equal(slept, 0);
  });

  test("a policy of one attempt never retries, and an invalid policy is rejected", async () => {
    let calls = 0;
    const once = withBoundedRetry(
      () => {
        calls += 1;
        return Promise.reject(new Error("x"));
      },
      { policy: { maxAttempts: 1, baseDelayMs: 0 } },
    );
    await assert.rejects(once());
    assert.equal(calls, 1);
    assert.throws(
      () =>
        withBoundedRetry(() => Promise.resolve(), {
          policy: { maxAttempts: 0, baseDelayMs: 0 },
        }),
      RangeError,
    );
  });

  test("logs the error class name only, never the message", async () => {
    const lines: string[] = [];
    const logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: (msg: string, fields?: Record<string, unknown>) => {
        lines.push(JSON.stringify({ msg, ...fields }));
      },
      error: () => undefined,
      child: () => logger,
    };
    const handler = withBoundedRetry(
      () => Promise.reject(new TypeError("secret@example.org")),
      {
        policy: { maxAttempts: 2, baseDelayMs: 0 },
        logger,
        sleep: () => Promise.resolve(),
      },
    );
    await assert.rejects(handler());
    assert.equal(lines.length, 2);
    assert.ok(lines.every((line) => !line.includes("secret@example.org")));
    assert.ok(lines.every((line) => line.includes("TypeError")));
  });
});
