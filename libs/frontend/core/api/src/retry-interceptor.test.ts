import "@angular/compiler";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import { expect, test } from "vitest";
import type { ApiHttpResponse } from "./api-client.ts";
import type { PreparedRequest } from "./request-builder.ts";
import { createRetryInterceptor } from "./retry-interceptor.ts";

const policy = {
  maxAttempts: 2,
  baseDelayMs: 100,
  maxDelayMs: 1000,
  maxRetryAfterMs: 5000,
};
const ok: ApiHttpResponse = { status: 200, body: null, headers: {} };

const request = (method: PreparedRequest["method"]): PreparedRequest => ({
  method,
  url: "https://api.test/api/v1/x",
  path: "/x",
  headers: {},
  credentials: "omit",
  correlationId: "c-1",
  isAuthEndpoint: false,
  hasBearer: false,
});

const apiError = (over: Partial<ApiError>): ApiError => ({
  kind: "unknown",
  code: "X",
  i18nKey: "errors.x",
  retryable: false,
  ...over,
});

const setup = (results: Array<ApiHttpResponse | ApiError>) => {
  const waits: number[] = [];
  let calls = 0;
  const next = async (): Promise<ApiHttpResponse> => {
    const r = results[Math.min(calls, results.length - 1)] as
      ApiHttpResponse | ApiError;
    calls += 1;
    if ("kind" in r) throw r;
    return r;
  };
  const interceptor = createRetryInterceptor({
    policy,
    random: () => 0.5,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  return { interceptor, next, waits, calls: () => calls };
};

test("retries a GET after a network failure and returns the success", async () => {
  const s = setup([apiError({ kind: "network", code: "NETWORK" }), ok]);
  await expect(s.interceptor(request("GET"), s.next)).resolves.toBe(ok);
  expect(s.calls()).toBe(2);
  expect(s.waits).toEqual([50]);
});

test("surfaces the final ApiError with retryAfterSeconds after the bound, Retry-After capped", async () => {
  const err = apiError({
    kind: "unknown",
    code: "RATE_LIMITED",
    status: 429,
    retryAfterSeconds: 999,
  });
  const s = setup([err]);
  await expect(s.interceptor(request("HEAD"), s.next)).rejects.toBe(err);
  expect(s.calls()).toBe(3);
  expect(s.waits).toEqual([5000, 5000]);
});

test("never retries mutating methods", async () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
    const s = setup([apiError({ kind: "network", code: "NETWORK" }), ok]);
    await expect(s.interceptor(request(method), s.next)).rejects.toMatchObject({
      kind: "network",
    });
    expect(s.calls()).toBe(1);
  }
});

test("does not retry timeouts, cancellations or non-retryable statuses", async () => {
  for (const err of [
    apiError({ kind: "timeout", code: "TIMEOUT" }),
    apiError({ kind: "cancelled", code: "CANCELLED" }),
    apiError({ status: 500, code: "INTERNAL_ERROR" }),
  ]) {
    const s = setup([err, ok]);
    await expect(s.interceptor(request("GET"), s.next)).rejects.toBe(err);
    expect(s.calls()).toBe(1);
  }
});

test("rethrows non-ApiError failures untouched", async () => {
  const boom = new Error("boom");
  const interceptor = createRetryInterceptor({
    policy,
    sleep: async () => undefined,
  });
  await expect(
    interceptor(request("GET"), () => Promise.reject(boom)),
  ).rejects.toBe(boom);
});
