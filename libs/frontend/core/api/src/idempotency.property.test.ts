import "@angular/compiler";
import { propertyParameters } from "@pantryloop/frontend-test-tools/property";
import fc from "fast-check";
import { describe, expect, test } from "vitest";

import { ApiClient, type ApiTransport } from "./api-client.ts";
import {
  createSubmission,
  IDEMPOTENCY_HEADER,
  idempotencyExempt,
  type Submission,
} from "./idempotency.ts";
import { createRetryInterceptor } from "./retry-interceptor.ts";
import type { PreparedRequest } from "./request-builder.ts";

const METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;

interface Attempt {
  readonly submission: number;
  readonly method: (typeof METHODS)[number];
  /** The transport fails this attempt with a network error, so the caller retries or replays. */
  readonly fails: boolean;
}

const attemptArb = fc.record({
  submission: fc.integer({ min: 0, max: 5 }),
  method: fc.constantFrom(...METHODS),
  fails: fc.boolean(),
});

const buildClient = (
  seen: PreparedRequest[],
  failNext: () => boolean,
): ApiClient => {
  const transport: ApiTransport = async (request) => {
    seen.push(request);
    if (failNext()) {
      throw {
        kind: "network",
        code: "CLIENT_NETWORK_FAILURE",
        i18nKey: "errors.network",
        retryable: true,
      };
    }
    return { status: 200, body: null, headers: {} };
  };
  let n = 0;
  return new ApiClient({
    runtime: { apiBaseUrl: "https://api.pantryloop.example" },
    context: { getActiveOrganizationId: () => "org-1", getLocale: () => "en" },
    tokens: { getAccessToken: async () => "tok" },
    platform: "web",
    transport,
    interceptors: [
      createRetryInterceptor({ random: () => 0, sleep: async () => undefined }),
    ],
    newCorrelationId: () => `corr-${(n += 1)}`,
  });
};

const send = async (
  client: ApiClient,
  attempt: Attempt,
  submission: Submission,
): Promise<void> => {
  const path = "/donations";
  try {
    if (attempt.method === "DELETE") await client.delete(path, submission);
    else if (attempt.method === "POST")
      await client.post(path, { a: 1 }, submission);
    else if (attempt.method === "PUT")
      await client.put(path, { a: 1 }, submission);
    else await client.patch(path, { a: 1 }, submission);
  } catch {
    // A failed attempt is replayed by the caller with the same submission.
  }
};

describe("Idempotency keys", () => {
  test("Feature: pl-001-frontend-foundation, Property 6: keys are stable per submission and distinct across submissions", async () => {
    // Validates: Requirement 20.6
    await fc.assert(
      fc.asyncProperty(
        fc.array(attemptArb, { minLength: 1, maxLength: 30 }),
        async (attempts) => {
          const seen: PreparedRequest[] = [];
          let current: Attempt | undefined;
          const client = buildClient(seen, () => current?.fails === true);
          const submissions = new Map<number, Submission>();
          const sentBy: number[] = [];
          for (const attempt of attempts) {
            current = attempt;
            let submission = submissions.get(attempt.submission);
            if (submission === undefined) {
              submission = createSubmission();
              submissions.set(attempt.submission, submission);
            }
            const before = seen.length;
            await send(client, attempt, submission);
            for (let i = before; i < seen.length; i += 1)
              sentBy.push(attempt.submission);
          }
          const keyById = new Map<number, string>();
          seen.forEach((request, i) => {
            const id = sentBy[i] as number;
            const key = request.headers[IDEMPOTENCY_HEADER];
            if (key === undefined) throw new Error("missing Idempotency-Key");
            const known = keyById.get(id);
            if (known === undefined) keyById.set(id, key);
            else if (known !== key)
              throw new Error(`key changed within submission ${id}`);
          });
          const keys = [...keyById.values()];
          return new Set(keys).size === keys.length;
        },
      ),
      propertyParameters(),
    );
  });

  test("an exempt call sends no Idempotency-Key", async () => {
    const seen: PreparedRequest[] = [];
    const client = buildClient(seen, () => false);
    await client.post("/auth/session", {}, idempotencyExempt("auth endpoint"));
    expect(seen[0]?.headers[IDEMPOTENCY_HEADER]).toBeUndefined();
  });
});
