import fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  buildRequest,
  isSafeApiPath,
  type ApiRequestSpec,
  type BuildRequestInput,
  type PreparedRequest,
} from "./request-builder.ts";

const BASE = "https://api.pantryloop.example";
const CID = "cid-1.test_2";

const input = (
  spec: ApiRequestSpec,
  over: Partial<BuildRequestInput> = {},
): BuildRequestInput => ({
  spec,
  apiBaseUrl: BASE,
  platform: "web",
  accessToken: "tok-abc",
  activeOrganizationId: "org-1",
  locale: "gu",
  correlationId: CID,
  ...over,
});

const ok = (result: ReturnType<typeof buildRequest>): PreparedRequest => {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.kind}`);
  return result.request;
};

describe("buildRequest", () => {
  test("prefixes the base URL, attaches bearer, organization, locale and correlation id", () => {
    const r = ok(
      buildRequest(
        input({
          method: "GET",
          path: "/donations",
          query: { limit: 5, q: "a b", skip: undefined },
        }),
      ),
    );
    expect(r.url).toBe(`${BASE}/api/v1/donations?limit=5&q=a+b`);
    expect(r.headers).toEqual({
      "x-correlation-id": CID,
      "Accept-Language": "gu",
      Authorization: "Bearer tok-abc",
      "X-Active-Organization-Id": "org-1",
    });
    expect(r.credentials).toBe("omit");
    expect(r.cache).toBe("no-store");
  });

  test("keeps a base path and drops a trailing slash", () => {
    const r = ok(
      buildRequest(
        input({ method: "GET", path: "/me" }, { apiBaseUrl: `${BASE}/gw/` }),
      ),
    );
    expect(r.url).toBe(`${BASE}/gw/api/v1/me`);
  });

  test.each(["/auth/session", "/auth/refresh"] as const)(
    "%s carries no bearer and no organization",
    (path) => {
      const r = ok(buildRequest(input({ method: "POST", path })));
      expect(r.headers["Authorization"]).toBeUndefined();
      expect(r.headers["X-Active-Organization-Id"]).toBeUndefined();
      expect(r.headers["X-Client-Platform"]).toBe("web");
      expect(r.credentials).toBe("include");
      expect(r.cache).toBe("no-store");
    },
  );

  test("logout takes the bearer when a session exists and works without one", () => {
    expect(
      ok(buildRequest(input({ method: "POST", path: "/auth/logout" }))).headers[
        "Authorization"
      ],
    ).toBe("Bearer tok-abc");
    const bare = ok(
      buildRequest(
        input({ method: "POST", path: "/auth/logout" }, { accessToken: null }),
      ),
    );
    expect(bare.headers["Authorization"]).toBeUndefined();
  });

  test.each(["capacitor", "electron"] as const)(
    "%s never sends credentials include",
    (platform) => {
      const r = ok(
        buildRequest(
          input({ method: "POST", path: "/auth/refresh" }, { platform }),
        ),
      );
      expect(r.credentials).toBe("omit");
      expect(r.headers["X-Client-Platform"]).toBe(platform);
    },
  );

  test("X-Client-Platform is absent outside the auth endpoints", () => {
    expect(
      ok(buildRequest(input({ method: "GET", path: "/me" }))).headers[
        "X-Client-Platform"
      ],
    ).toBeUndefined();
  });

  test("omits the organization header without an active organization and on the switch call", () => {
    expect(
      ok(
        buildRequest(
          input({ method: "GET", path: "/me" }, { activeOrganizationId: null }),
        ),
      ).headers["X-Active-Organization-Id"],
    ).toBeUndefined();
    expect(
      ok(
        buildRequest(input({ method: "PUT", path: "/me/active-organization" })),
      ).headers["X-Active-Organization-Id"],
    ).toBeUndefined();
  });

  test("an unauthenticated public request has no bearer and no forced cache mode", () => {
    const r = ok(
      buildRequest(
        input({ method: "GET", path: "/public/x", authenticated: false }),
      ),
    );
    expect(r.headers["Authorization"]).toBeUndefined();
    expect(r.cache).toBeUndefined();
  });

  test("an authenticated request without a token fails as unauthenticated", () => {
    const r = buildRequest(
      input({ method: "GET", path: "/me" }, { accessToken: null }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("unauthenticated");
  });

  test.each([
    "/internal/v1/x",
    "/a/internal",
    "/a/INTERNAL/b",
    "/a/%69nternal/b",
    "/a/%2569nternal/b",
    "/a/..%2Finternal",
    "/a/../b",
    "//evil.example/x",
    "/a?x=1",
    "/a#f",
    "/a\\b",
    "https://evil.example/x",
    "no-slash",
    "/a%zz",
  ])("rejects unsafe path %s", (path) => {
    expect(isSafeApiPath(path)).toBe(false);
    const r = buildRequest(input({ method: "GET", path }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("contract");
  });

  test.each([
    ["non-http base", { apiBaseUrl: "ftp://x.example" }],
    ["relative base", { apiBaseUrl: "/gateway" }],
    ["credentials in base", { apiBaseUrl: "https://u:p@x.example" }],
    ["bad locale", { locale: "en\r\nX: y" }],
    ["bad organization id", { activeOrganizationId: "org\r\nX: y" }],
    ["bad correlation id", { correlationId: "has space" }],
  ] as const)("fails closed on %s", (_name, over) => {
    expect(buildRequest(input({ method: "GET", path: "/me" }, over)).ok).toBe(
      false,
    );
  });

  test("accepts only Idempotency-Key and Content-Type from callers", () => {
    const r = ok(
      buildRequest(
        input({
          method: "POST",
          path: "/x",
          headers: { "idempotency-key": "k1" },
        }),
      ),
    );
    expect(r.headers["Idempotency-Key"]).toBe("k1");
    for (const name of [
      "Authorization",
      "x-correlation-id",
      "X-Active-Organization-Id",
      "X-Client-Platform",
      "Accept-Language",
      "Cookie",
    ]) {
      expect(
        buildRequest(
          input({ method: "POST", path: "/x", headers: { [name]: "v" } }),
        ).ok,
      ).toBe(false);
    }
  });
});

describe("buildRequest properties", () => {
  const platforms = fc.constantFrom(
    ...(["web", "capacitor", "electron"] as const),
  );
  const segment = fc.stringMatching(/^[A-Za-z0-9._~%-]{0,8}$/);
  const anyPath = fc
    .array(segment, { minLength: 1, maxLength: 4 })
    .map((parts) => `/${parts.join("/")}`);

  test("accepted requests stay on the base origin, under /api/v1, and never contain /internal", () => {
    // Validates: Requirements 18.1, 18.7
    fc.assert(
      fc.property(anyPath, platforms, (path, platform) => {
        const result = buildRequest(
          input({ method: "GET", path }, { platform }),
        );
        if (!result.ok) return true;
        const url = new URL(result.request.url);
        return (
          url.origin === BASE &&
          url.pathname.startsWith("/api/v1/") &&
          !/\/internal/i.test(decodeURIComponent(url.pathname))
        );
      }),
      { numRuns: 300 },
    );
  });

  test("a path containing /internal in any case is never accepted", () => {
    // Validates: Requirement 18.1
    fc.assert(
      fc.property(
        anyPath,
        anyPath,
        fc.constantFrom("/internal", "/Internal", "/INTERNAL", "/%69nternal"),
        (a, b, marker) => {
          return !buildRequest(
            input({ method: "GET", path: `${a}${marker}${b}` }),
          ).ok;
        },
      ),
      { numRuns: 200 },
    );
  });

  test("credentials include appears only for web on an auth endpoint, and the token only in Authorization", () => {
    // Validates: Requirements 18.2, 18.6, 18.7
    fc.assert(
      fc.property(
        platforms,
        fc.constantFrom(
          "/auth/session",
          "/auth/refresh",
          "/auth/logout",
          "/me",
          "/donations",
        ),
        (platform, path) => {
          const r = buildRequest(
            input({ method: "POST", path, query: { page: 1 } }, { platform }),
          );
          if (!r.ok) return false;
          const { request } = r;
          const expectInclude = platform === "web" && request.isAuthEndpoint;
          const tokenElsewhere = Object.entries(request.headers).some(
            ([k, v]) => k !== "Authorization" && v.includes("tok-abc"),
          );
          return (
            (request.credentials === "include") === expectInclude &&
            !tokenElsewhere &&
            !request.url.includes("tok-abc")
          );
        },
      ),
    );
  });
});
