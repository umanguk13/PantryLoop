import "@angular/compiler";
import { describe, expect, expectTypeOf, test } from "vitest";
import {
  ApiClient,
  type ApiHttpResponse,
  type ApiInterceptor,
} from "./api-client.ts";
import type { PreparedRequest } from "./request-builder.ts";
import {
  applyIdempotency,
  createSubmission,
  idempotencyExempt,
  isIdempotencyExempt,
  type ApiCallSpec,
  type IdempotencyArg,
} from "./idempotency.ts";

const OK: ApiHttpResponse = { status: 200, body: null, headers: {} };

const newClient = (
  interceptors: readonly ApiInterceptor[] = [],
): { client: ApiClient; sent: PreparedRequest[] } => {
  const sent: PreparedRequest[] = [];
  let n = 0;
  const client = new ApiClient({
    runtime: { apiBaseUrl: "https://api.pantryloop.example" },
    context: { getActiveOrganizationId: () => "org-1", getLocale: () => "en" },
    tokens: { getAccessToken: async () => "tok" },
    platform: "web",
    transport: async (request) => {
      sent.push(request);
      return OK;
    },
    interceptors,
    newCorrelationId: () => `corr-${(n += 1)}`,
  });
  return { client, sent };
};

describe("Submission handles", () => {
  test("different submissions have different keys", () => {
    expect(createSubmission().key).not.toBe(createSubmission().key);
  });

  test("a submission key is stable and the handle is immutable", () => {
    const submission = createSubmission(() => "key-1");
    expect(submission.key).toBe("key-1");
    expect(Object.isFrozen(submission)).toBe(true);
  });

  test("rejects an unusable key and an empty exemption reason", () => {
    expect(() => createSubmission(() => "")).toThrow(RangeError);
    expect(() => createSubmission(() => "has space")).toThrow(RangeError);
    expect(() => idempotencyExempt("  ")).toThrow(RangeError);
  });

  test("distinguishes a submission from an exemption", () => {
    expect(isIdempotencyExempt(idempotencyExempt("no key on login"))).toBe(
      true,
    );
    expect(isIdempotencyExempt(createSubmission())).toBe(false);
  });
});

describe("applyIdempotency", () => {
  test("sets Idempotency-Key from the submission and drops a caller-supplied value", () => {
    const submission = createSubmission(() => "key-a");
    const spec = applyIdempotency({
      method: "POST",
      path: "/donations",
      idempotency: submission,
      headers: {
        "idempotency-key": "forged",
        "Content-Type": "application/json",
      },
    });
    expect(spec.headers).toEqual({
      "Content-Type": "application/json",
      "Idempotency-Key": "key-a",
    });
  });

  test("an exemption sends no key, even if the caller supplied one", () => {
    const spec = applyIdempotency({
      method: "POST",
      path: "/auth/session",
      idempotency: idempotencyExempt("login"),
      headers: { "Idempotency-Key": "forged" },
    });
    expect(spec.headers).toEqual({});
  });

  test("GET carries no key", () => {
    expect(applyIdempotency({ method: "GET", path: "/me" }).headers).toEqual(
      {},
    );
  });
});

describe("ApiClient with idempotency", () => {
  test("every mutating method sends the submission key", async () => {
    const { client, sent } = newClient();
    const s = createSubmission(() => "key-m");
    await client.post("/a", {}, s);
    await client.put("/a", {}, s);
    await client.patch("/a", {}, s);
    await client.delete("/a", s);
    expect(sent.map((r) => [r.method, r.headers["Idempotency-Key"]])).toEqual([
      ["POST", "key-m"],
      ["PUT", "key-m"],
      ["PATCH", "key-m"],
      ["DELETE", "key-m"],
    ]);
  });

  test("two submissions send different keys", async () => {
    const { client, sent } = newClient();
    await client.post("/a", {}, createSubmission());
    await client.post("/a", {}, createSubmission());
    expect(sent[0]?.headers["Idempotency-Key"]).not.toBe(
      sent[1]?.headers["Idempotency-Key"],
    );
  });

  test("a replay of the prepared request (post-refresh) reuses the same key", async () => {
    const replay: ApiInterceptor = async (request, next) => {
      await next(request);
      return next(request);
    };
    const { client, sent } = newClient([replay]);
    await client.post(
      "/a",
      {},
      createSubmission(() => "key-r"),
    );
    expect(sent).toHaveLength(2);
    expect(sent.map((r) => r.headers["Idempotency-Key"])).toEqual([
      "key-r",
      "key-r",
    ]);
  });

  test("an exempt call sends no Idempotency-Key", async () => {
    const { client, sent } = newClient();
    await client.post("/a", {}, idempotencyExempt("endpoint takes no key"));
    expect(sent[0]?.headers["Idempotency-Key"]).toBeUndefined();
  });
});

describe("compile-time requirement", () => {
  const { client } = newClient();
  const never = (fn: () => unknown): void => void fn;

  test("mutating calls without the argument do not compile", () => {
    never(() => {
      // @ts-expect-error the idempotency argument is required
      void client.post("/a", {});
      // @ts-expect-error the idempotency argument is required
      void client.put("/a", {});
      // @ts-expect-error the idempotency argument is required
      void client.patch("/a", {});
      // @ts-expect-error the idempotency argument is required
      void client.delete("/a");
      // @ts-expect-error a mutating request spec needs `idempotency`
      void client.request({ method: "POST", path: "/a" });
      // @ts-expect-error a plain string is not a submission or an exemption
      void client.post("/a", {}, "key");
      // @ts-expect-error a structurally similar object is not a submission
      void client.post("/a", {}, { key: "forged" });
      // @ts-expect-error a reason-shaped object is not an exemption
      void client.post("/a", {}, { reason: "forged" });
      // @ts-expect-error reads take no idempotency
      void client.request({
        method: "GET",
        path: "/a",
        idempotency: createSubmission(),
      });
    });
    expectTypeOf<IdempotencyArg>().toEqualTypeOf<
      ReturnType<typeof createSubmission> | ReturnType<typeof idempotencyExempt>
    >();
    expectTypeOf<Extract<ApiCallSpec, { method: "POST" }>>().toHaveProperty(
      "idempotency",
    );
  });
});
