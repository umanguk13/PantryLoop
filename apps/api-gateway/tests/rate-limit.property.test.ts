/**
 * Property test for gateway rate limiting (PL-002 task 6.2).
 *
 * Property 14: Rate limiting enforces the configured threshold. Validates R21, R22, R40.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import type { Request, Response } from "express";
import fc from "fast-check";
import {
  InMemoryCounterStore,
  rateLimiter,
} from "../src/middleware/rate-limit.ts";
import type {
  RateLimitCounterStore,
  RateLimitPolicy,
} from "../src/middleware/rate-limit.ts";

const NUM_RUNS = 100;

const logger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => logger,
};

const failingStore: RateLimitCounterStore = {
  increment: () => Promise.reject(new Error("redis down")),
};

interface Outcome {
  readonly error: unknown;
  readonly retryAfter: string | undefined;
}

/** Runs one request through the middleware and resolves when `next` is called. */
function hit(
  handler: ReturnType<typeof rateLimiter>,
  path: string,
): Promise<Outcome> {
  return new Promise((resolve) => {
    let retryAfter: string | undefined;
    const req = {
      path,
      method: path === "/api/v1/donations" ? "GET" : "POST",
      headers: {},
      socket: { remoteAddress: "203.0.113.7" },
    } as unknown as Request;
    const res = {
      locals: {},
      setHeader: (name: string, value: string) => {
        if (name.toLowerCase() === "retry-after") retryAfter = value;
      },
    } as unknown as Response;
    handler(req, res, (error?: unknown) => {
      resolve({ error, retryAfter });
    });
  });
}

const policy = fc.record({
  windowSeconds: fc.integer({ min: 1, max: 3600 }),
  max: fc.integer({ min: 1, max: 20 }),
});

// Fixed time at a window start so all requests fall in one window.
const fixedNow = (p: RateLimitPolicy): (() => number) => {
  const startSeconds = p.windowSeconds * 1_000_000;
  return () => startSeconds * 1000;
};

describe("rate limit properties", () => {
  it("Property 14: requests at or under the threshold pass, sensitive requests over it get 429 RATE_LIMITED with Retry-After, with Redis up or down", async () => {
    // **Validates: Requirements 21, 22, 40**
    await fc.assert(
      fc.asyncProperty(
        policy,
        fc.integer({ min: 1, max: 40 }),
        fc.constantFrom("up", "down", "none"),
        fc.constantFrom(
          "/api/v1/auth/session",
          "/api/v1/ai/suggest",
          "/api/v1/me/active-organization",
        ),
        async (p, n, storeMode, path) => {
          const store =
            storeMode === "up"
              ? new InMemoryCounterStore(fixedNow(p))
              : storeMode === "down"
                ? failingStore
                : undefined;
          const handler = rateLimiter({
            policies: { sensitive: p, general: p },
            store,
            logger,
            nowMs: fixedNow(p),
          });

          for (let i = 1; i <= n; i += 1) {
            const { error, retryAfter } = await hit(handler, path);
            if (i <= p.max) {
              assert.equal(error, undefined, `request ${i} must pass`);
              assert.equal(retryAfter, undefined);
            } else {
              assert.ok(
                error instanceof AppError,
                `request ${i} must be rejected`,
              );
              assert.equal(error.status, 429);
              assert.equal(error.code, "RATE_LIMITED");
              assert.ok(retryAfter !== undefined);
              const seconds = Number(retryAfter);
              assert.ok(Number.isInteger(seconds));
              assert.ok(seconds >= 1 && seconds <= p.windowSeconds);
            }
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("Property 14: general class is permitted at or under the threshold and, when the store is up, rejected over it", async () => {
    // **Validates: Requirements 21, 22, 40**
    await fc.assert(
      fc.asyncProperty(
        policy,
        fc.integer({ min: 1, max: 40 }),
        async (p, n) => {
          const handler = rateLimiter({
            policies: { general: p },
            store: new InMemoryCounterStore(fixedNow(p)),
            logger,
            nowMs: fixedNow(p),
          });
          for (let i = 1; i <= n; i += 1) {
            const { error } = await hit(handler, "/api/v1/donations");
            if (i <= p.max) assert.equal(error, undefined);
            else assert.ok(error instanceof AppError && error.status === 429);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
