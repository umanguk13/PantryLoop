import { expect, test } from "vitest";
import * as entry from "./index.ts";
import {
  REDACTED,
  decideRetry,
  generateCorrelationId,
  redact,
  redactString,
} from "./index.ts";

const policy = {
  maxAttempts: 3,
  baseDelayMs: 100,
  maxDelayMs: 1000,
  maxRetryAfterMs: 5000,
};

test("public entry point loads", () => {
  expect(typeof entry).toBe("object");
});

test("redactString masks email, phone, bearer token, JWT and address text", () => {
  const out = redactString(
    "mail a@b.com call +91 98765 43210 Bearer abc.def eyJhbGci.eyJzdWIi.sig at 12 Station Road",
  );
  expect(out).not.toMatch(/a@b\.com|98765|abc\.def|eyJhbGci|Station Road/);
  expect(out).toContain(REDACTED);
});

test("redact removes sensitive keys deeply without mutating input", () => {
  const input = { user: { email: "x@y.com", note: "ok" }, token: "t" };
  const out = redact(input) as {
    user: { email: string; note: string };
    token: string;
  };
  expect(out.token).toBe(REDACTED);
  expect(out.user.email).toBe(REDACTED);
  expect(out.user.note).toBe("ok");
  expect(input.token).toBe("t");
});

test("generateCorrelationId returns distinct UUID-shaped values", () => {
  const a = generateCorrelationId();
  expect(a).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  expect(generateCorrelationId()).not.toBe(a);
});

test("decideRetry retries GET on 503 with full jitter and stops at the bound", () => {
  const outcome = { kind: "status", status: 503 } as const;
  expect(
    decideRetry({
      method: "GET",
      outcome,
      attempt: 1,
      policy,
      random: () => 0.5,
    }),
  ).toEqual({
    retry: true,
    delayMs: 100,
  });
  expect(
    decideRetry({ method: "GET", outcome, attempt: 3, policy }).retry,
  ).toBe(false);
});

test("decideRetry never retries POST or non-retryable statuses", () => {
  expect(
    decideRetry({
      method: "POST",
      outcome: { kind: "network-failure" },
      attempt: 0,
      policy,
    }).retry,
  ).toBe(false);
  expect(
    decideRetry({
      method: "GET",
      outcome: { kind: "status", status: 500 },
      attempt: 0,
      policy,
    }).retry,
  ).toBe(false);
});

test("decideRetry honors Retry-After as a lower bound, capped", () => {
  const base = { method: "HEAD", attempt: 0, policy, random: () => 0 };
  expect(
    decideRetry({
      ...base,
      outcome: { kind: "status", status: 429, retryAfterSeconds: 2 },
    }),
  ).toEqual({ retry: true, delayMs: 2000 });
  expect(
    decideRetry({
      ...base,
      outcome: { kind: "status", status: 429, retryAfterSeconds: 999 },
    }),
  ).toEqual({ retry: true, delayMs: 5000 });
});
