import "@angular/compiler";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import { describe, expect, test } from "vitest";
import type { ApiHttpResponse } from "./api-client.ts";
import { createApiOutcomeBus, type ApiOutcome } from "./api-outcome.ts";
import {
  createOutcomeInterceptor,
  createWriteBlockInterceptor,
} from "./api-outcome-interceptor.ts";
import type { PreparedRequest } from "./request-builder.ts";

// Validates: Requirements 17.3, 17.4, 17.5, 17.6

const ok: ApiHttpResponse = { status: 200, body: null, headers: {} };

const request = (over: Partial<PreparedRequest> = {}): PreparedRequest => ({
  method: "GET",
  url: "https://api.test/api/v1/donations",
  path: "/donations",
  headers: { Authorization: "Bearer secret-token" },
  body: { exactAddress: "12 Private Lane" },
  credentials: "omit",
  correlationId: "c-1",
  isAuthEndpoint: false,
  hasBearer: true,
  ...over,
});

const apiError = (over: Partial<ApiError>): ApiError => ({
  kind: "unknown",
  code: "X",
  i18nKey: "errors.x",
  retryable: false,
  ...over,
});

const failing = (error: unknown) => async (): Promise<ApiHttpResponse> => {
  throw error;
};

const collect = () => {
  const bus = createApiOutcomeBus();
  const seen: ApiOutcome[] = [];
  bus.outcomes.subscribe((o) => seen.push(o));
  return { bus, seen };
};

describe("outcome interceptor", () => {
  test.each([
    ["unauthenticated", "UNAUTHENTICATED", 401],
    ["forbidden", "FORBIDDEN", 403],
    ["organizationSuspended", "ORGANIZATION_SUSPENDED", 403],
    ["authProviderUnavailable", "AUTH_PROVIDER_UNAVAILABLE", 503],
  ] as const)(
    "publishes %s and rethrows the same error",
    async (kind, code, status) => {
      const { bus, seen } = collect();
      const error = apiError({ kind, code, status, correlationId: "srv-1" });
      await expect(
        createOutcomeInterceptor(bus)(request(), failing(error)),
      ).rejects.toBe(error);
      expect(seen).toEqual([
        {
          kind,
          code,
          status,
          correlationId: "srv-1",
          requestClass: "read",
          isAuthEndpoint: false,
        },
      ]);
    },
  );

  test("publishes only classification facts: no body, header, path or token", async () => {
    const { bus, seen } = collect();
    await createOutcomeInterceptor(bus)(
      request({ method: "POST" }),
      failing(apiError({ kind: "forbidden", code: "FORBIDDEN", status: 403 })),
    ).catch(() => undefined);
    const text = JSON.stringify(seen);
    expect(text).not.toContain("secret-token");
    expect(text).not.toContain("Private Lane");
    expect(text).not.toContain("/donations");
    expect(seen[0]?.requestClass).toBe("write");
    expect(seen[0]?.correlationId).toBe("c-1");
  });

  test("never publishes for /auth/session, whatever the error", async () => {
    const { bus, seen } = collect();
    const interceptor = createOutcomeInterceptor(bus);
    for (const kind of [
      "unauthenticated",
      "forbidden",
      "authProviderUnavailable",
    ] as const) {
      await interceptor(
        request({
          method: "POST",
          path: "/auth/session",
          isAuthEndpoint: true,
        }),
        failing(apiError({ kind })),
      ).catch(() => undefined);
    }
    expect(seen).toEqual([]);
  });

  test("publishes /auth/refresh failures and marks them as auth endpoint", async () => {
    const { bus, seen } = collect();
    await createOutcomeInterceptor(bus)(
      request({ method: "POST", path: "/auth/refresh", isAuthEndpoint: true }),
      failing(apiError({ kind: "unauthenticated", code: "UNAUTHENTICATED" })),
    ).catch(() => undefined);
    expect(seen[0]?.isAuthEndpoint).toBe(true);
  });

  test.each([
    "tokenExpired",
    "notFound",
    "validation",
    "network",
    "timeout",
    "cancelled",
    "upstreamUnavailable",
    "unknown",
  ] as const)("ignores kind %s", async (kind) => {
    const { bus, seen } = collect();
    await createOutcomeInterceptor(bus)(
      request(),
      failing(apiError({ kind })),
    ).catch(() => undefined);
    expect(seen).toEqual([]);
  });

  test("success publishes nothing and a throwing subscriber does not change the error", async () => {
    const { bus, seen } = collect();
    expect(await createOutcomeInterceptor(bus)(request(), async () => ok)).toBe(
      ok,
    );
    expect(seen).toEqual([]);
    const error = apiError({ kind: "forbidden", code: "FORBIDDEN" });
    const throwing = {
      outcomes: bus.outcomes,
      publish: () => {
        throw new Error("boom");
      },
    };
    await expect(
      createOutcomeInterceptor(throwing)(request(), failing(error)),
    ).rejects.toBe(error);
  });

  test("a non-ApiError failure is rethrown untouched", async () => {
    const { bus, seen } = collect();
    const boom = new Error("boom");
    await expect(
      createOutcomeInterceptor(bus)(request(), failing(boom)),
    ).rejects.toBe(boom);
    expect(seen).toEqual([]);
  });
});

describe("write block interceptor", () => {
  const blocked = { isWriteBlocked: () => true };
  const open = { isWriteBlocked: () => false };
  const neverSent = async (): Promise<ApiHttpResponse> => {
    throw new Error("must not be sent");
  };

  test.each(["POST", "PUT", "PATCH", "DELETE"] as const)(
    "rejects a %s locally with organizationSuspended",
    async (method) => {
      const error: unknown = await createWriteBlockInterceptor(blocked)(
        request({ method }),
        neverSent,
      ).catch((e: unknown) => e);
      expect(isApiError(error)).toBe(true);
      expect(error).toMatchObject({
        kind: "organizationSuspended",
        code: "ORGANIZATION_SUSPENDED",
        status: 403,
        correlationId: "c-1",
      });
    },
  );

  test("lets reads, auth endpoints and the active-organization switch through", async () => {
    const interceptor = createWriteBlockInterceptor(blocked);
    expect(await interceptor(request({ method: "GET" }), async () => ok)).toBe(
      ok,
    );
    expect(
      await interceptor(
        request({ method: "POST", path: "/auth/logout", isAuthEndpoint: true }),
        async () => ok,
      ),
    ).toBe(ok);
    expect(
      await interceptor(
        request({ method: "PUT", path: "/me/active-organization" }),
        async () => ok,
      ),
    ).toBe(ok);
  });

  test("lets writes through while not blocked, or when the blocker throws", async () => {
    expect(
      await createWriteBlockInterceptor(open)(
        request({ method: "POST" }),
        async () => ok,
      ),
    ).toBe(ok);
    const throwing = {
      isWriteBlocked: (): boolean => {
        throw new Error("boom");
      },
    };
    expect(
      await createWriteBlockInterceptor(throwing)(
        request({ method: "POST" }),
        async () => ok,
      ),
    ).toBe(ok);
  });
});
