import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { isPlatformRole } from "@pantryloop/frontend/shared/models";
import type {
  Membership,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import {
  ALL_FIXTURES,
  ERROR_FIXTURES,
  STABLE_ERROR_CODES,
  SUCCESS_FIXTURES,
  isPending,
  type ErrorEnvelopeBody,
  type MeResponseBody,
  type SessionResponseBody,
} from "./contract-fixtures.ts";
import {
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
  createMockGateway,
} from "./mock-gateway.ts";

// Read as data. Backend code is not imported.
interface EnvelopeSchema {
  properties: {
    error: {
      required: string[];
      properties: Record<string, { pattern?: string; maxLength?: number }>;
    };
  };
}
const schema = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../contracts/schemas/error-envelope.schema.json",
    ),
    "utf8",
  ),
) as EnvelopeSchema;
const errorSchema = schema.properties.error;

function envelopeViolations(body: unknown): string[] {
  const out: string[] = [];
  if (typeof body !== "object" || body === null) return ["not an object"];
  if (Object.keys(body).join() !== "error") out.push("top-level keys");
  const error = (body as { error?: Record<string, unknown> }).error;
  if (typeof error !== "object" || error === null)
    return [...out, "error missing"];
  for (const key of errorSchema.required)
    if (typeof error[key] !== "string") out.push(`${key} missing`);
  const allowed = Object.keys(errorSchema.properties);
  for (const key of Object.keys(error))
    if (!allowed.includes(key)) out.push(`extra key ${key}`);
  for (const key of ["code", "correlationId"] as const) {
    const pattern = errorSchema.properties[key]?.pattern;
    if (pattern !== undefined && !new RegExp(pattern).test(String(error[key])))
      out.push(`${key} pattern`);
  }
  const message = String(error["message"]);
  if (message.length < 1 || message.length > 500) out.push("message length");
  if (
    error["details"] !== undefined &&
    (typeof error["details"] !== "object" || error["details"] === null)
  ) {
    out.push("details type");
  }
  return out;
}

const isMembership = (m: Membership): boolean =>
  typeof m.organizationId === "string" &&
  isPlatformRole(m.role) &&
  ["DONOR", "NGO", "DELIVERY_PARTNER"].includes(m.organizationType) &&
  ["PENDING", "VERIFIED", "REJECTED", "SUSPENDED"].includes(
    m.organizationStatus,
  );

/** The wire body maps to the shared RequestContext (null becomes absent). */
const toContext = (me: MeResponseBody): RequestContext => ({
  userId: me.userId,
  memberships: me.memberships,
  ...(me.activeOrganizationId === null
    ? {}
    : { activeOrganizationId: me.activeOrganizationId }),
});

describe("error fixtures", () => {
  test("there is exactly one fixture per Requirement 19.3 code", () => {
    expect(STABLE_ERROR_CODES).toHaveLength(13);
    expect(Object.keys(ERROR_FIXTURES).sort()).toEqual(
      [...STABLE_ERROR_CODES].sort(),
    );
  });

  test.each(STABLE_ERROR_CODES)(
    "%s matches the shared error envelope",
    (code) => {
      const fixture = ERROR_FIXTURES[code];
      expect(envelopeViolations(fixture.response.body)).toEqual([]);
      expect((fixture.response.body as ErrorEnvelopeBody).error.code).toBe(
        code,
      );
      expect(fixture.response.status).toBeGreaterThanOrEqual(400);
    },
  );

  test("VALIDATION_FAILED carries issues as { path, message } only", () => {
    const body = ERROR_FIXTURES.VALIDATION_FAILED.response
      .body as ErrorEnvelopeBody;
    const issues = body.error.details?.["issues"] as {
      path: string;
      message: string;
    }[];
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues)
      expect(Object.keys(issue).sort()).toEqual(["message", "path"]);
  });

  test("RATE_LIMITED carries a Retry-After header", () => {
    expect(ERROR_FIXTURES.RATE_LIMITED.response.headers["retry-after"]).toBe(
      "30",
    );
  });

  test("statuses follow the integration contract catalogue", () => {
    const expected = {
      UNAUTHENTICATED: 401,
      TOKEN_EXPIRED: 401,
      FORBIDDEN: 403,
      ORGANIZATION_SUSPENDED: 403,
      NOT_FOUND: 404,
      VALIDATION_FAILED: 400,
      RATE_LIMITED: 429,
      PAYLOAD_TOO_LARGE: 413,
      UPSTREAM_UNAVAILABLE: 503,
      UPSTREAM_TIMEOUT: 504,
      AUTH_PROVIDER_UNAVAILABLE: 503,
      BAD_REQUEST: 400,
      INTERNAL_ERROR: 500,
    } as const;
    for (const code of STABLE_ERROR_CODES)
      expect(ERROR_FIXTURES[code].response.status).toBe(expected[code]);
  });
});

describe("success fixtures", () => {
  const sessionFixtures = [
    SUCCESS_FIXTURES.sessionCookieMode,
    SUCCESS_FIXTURES.sessionBodyMode,
    SUCCESS_FIXTURES.refreshCookieMode,
    SUCCESS_FIXTURES.refreshBodyMode,
  ];

  test.each(sessionFixtures.map((f) => [f.id, f] as const))(
    "%s is a session body",
    (_id, fixture) => {
      const body = fixture.response.body as SessionResponseBody;
      expect(body.tokenType).toBe("Bearer");
      expect(typeof body.accessToken).toBe("string");
      expect(new Date(body.expiresAt).toISOString()).toBe(body.expiresAt);
    },
  );

  test("refresh credential is in the body only in body mode", () => {
    expect(
      (SUCCESS_FIXTURES.sessionCookieMode.response.body as SessionResponseBody)
        .refreshToken,
    ).toBeUndefined();
    expect(
      (SUCCESS_FIXTURES.refreshCookieMode.response.body as SessionResponseBody)
        .refreshToken,
    ).toBeUndefined();
    expect(
      (SUCCESS_FIXTURES.sessionBodyMode.response.body as SessionResponseBody)
        .refreshToken,
    ).toBeTruthy();
    expect(
      (SUCCESS_FIXTURES.refreshBodyMode.response.body as SessionResponseBody)
        .refreshToken,
    ).toBeTruthy();
    expect(
      SUCCESS_FIXTURES.sessionCookieMode.response.headers["set-cookie"],
    ).toContain("HttpOnly");
  });

  test("logout is 204 with no body", () => {
    expect(SUCCESS_FIXTURES.logout.response.status).toBe(204);
    expect(SUCCESS_FIXTURES.logout.response.body).toBeUndefined();
  });

  test.each([
    SUCCESS_FIXTURES.meSingleMembership,
    SUCCESS_FIXTURES.meMultipleMembershipsUnresolved,
    SUCCESS_FIXTURES.activeOrganization,
  ])("$id parses as the shared RequestContext", (fixture) => {
    const me = fixture.response.body as MeResponseBody;
    expect(me.provider).toBe("supabase");
    expect(me.memberships.every(isMembership)).toBe(true);
    const context = toContext(me);
    if (context.activeOrganizationId !== undefined) {
      expect(me.memberships.map((m) => m.organizationId)).toContain(
        context.activeOrganizationId,
      );
    }
  });

  test("/me with several memberships leaves activeOrganizationId null", () => {
    expect(
      (
        SUCCESS_FIXTURES.meMultipleMembershipsUnresolved.response
          .body as MeResponseBody
      ).activeOrganizationId,
    ).toBeNull();
  });
});

describe("validated marking and privacy", () => {
  test("every fixture is validated against the published description and cites the contract", () => {
    for (const fixture of ALL_FIXTURES) {
      expect(fixture.status).toBe("validated");
      expect(isPending(fixture)).toBe(false);
      expect(fixture.source).not.toContain("TEMPORARY");
      expect(fixture.source).toContain("openapi.yaml");
      expect(fixture.source).toContain("PL-001-PL-002-INTEGRATION-CONTRACT");
    }
  });

  test("/me fixtures carry platformRoles and the correlation ID header (published MeResponse)", () => {
    for (const fixture of [
      SUCCESS_FIXTURES.meSingleMembership,
      SUCCESS_FIXTURES.meMultipleMembershipsUnresolved,
      SUCCESS_FIXTURES.activeOrganization,
    ]) {
      expect((fixture.response.body as MeResponseBody).platformRoles).toEqual(
        [],
      );
      expect(fixture.response.headers["x-correlation-id"]).toBeTruthy();
    }
  });

  test("auth and /me responses are no-store", () => {
    for (const fixture of Object.values(SUCCESS_FIXTURES)) {
      expect(fixture.response.headers["cache-control"]).toBe("no-store");
    }
  });
});

describe("mock gateway", () => {
  const login = { email: MOCK_VALID_EMAIL, password: MOCK_VALID_PASSWORD };

  test("session: cookie mode by default, body mode for capacitor, UNAUTHENTICATED for bad credentials", () => {
    const gw = createMockGateway();
    const web = gw.handle({
      method: "POST",
      path: "/api/v1/auth/session",
      body: login,
    });
    expect((web.body as SessionResponseBody).refreshToken).toBeUndefined();
    const mobile = gw.handle({
      method: "POST",
      path: "/api/v1/auth/session",
      headers: { "X-Client-Platform": "capacitor" },
      body: login,
    });
    expect((mobile.body as SessionResponseBody).refreshToken).toBeTruthy();
    const bad = gw.handle({
      method: "POST",
      path: "/api/v1/auth/session",
      body: { email: "x", password: "y" },
    });
    expect(bad.status).toBe(401);
    expect(envelopeViolations(bad.body)).toEqual([]);
  });

  test("refresh in body mode requires a refresh token", () => {
    const gw = createMockGateway();
    const headers = { "x-client-platform": "electron" };
    expect(
      gw.handle({
        method: "POST",
        path: "/api/v1/auth/refresh",
        headers,
        body: {},
      }).status,
    ).toBe(401);
    expect(
      gw.handle({
        method: "POST",
        path: "/api/v1/auth/refresh",
        headers,
        body: { refreshToken: "r" },
      }).status,
    ).toBe(200);
  });

  test("logout returns 204", () => {
    expect(
      createMockGateway().handle({
        method: "POST",
        path: "/api/v1/auth/logout",
      }).status,
    ).toBe(204);
  });

  test("/me needs a bearer token", () => {
    const gw = createMockGateway();
    expect(gw.handle({ method: "GET", path: "/api/v1/me" }).status).toBe(401);
    expect(
      gw.handle({
        method: "GET",
        path: "/api/v1/me",
        headers: { Authorization: "Bearer t" },
      }).status,
    ).toBe(200);
  });

  test("active-organization accepts a member organization and rejects others with FORBIDDEN", () => {
    const gw = createMockGateway();
    const headers = { authorization: "Bearer t" };
    const member = (
      SUCCESS_FIXTURES.activeOrganization.response.body as MeResponseBody
    ).memberships[0]?.organizationId;
    const okRes = gw.handle({
      method: "POST",
      path: "/api/v1/me/active-organization",
      headers,
      body: { organizationId: member },
    });
    expect((okRes.body as MeResponseBody).activeOrganizationId).toBe(member);
    const denied = gw.handle({
      method: "POST",
      path: "/api/v1/me/active-organization",
      headers,
      body: { organizationId: "not-a-member" },
    });
    expect(denied.status).toBe(403);
    expect((denied.body as ErrorEnvelopeBody).error.code).toBe("FORBIDDEN");
  });

  test("failNext serves the error fixture once, unknown paths are NOT_FOUND", () => {
    const gw = createMockGateway();
    gw.failNext("TOKEN_EXPIRED");
    expect(
      (
        gw.handle({ method: "GET", path: "/api/v1/me" })
          .body as ErrorEnvelopeBody
      ).error.code,
    ).toBe("TOKEN_EXPIRED");
    expect(gw.handle({ method: "GET", path: "/api/v1/nope" }).status).toBe(404);
    expect(gw.requests).toHaveLength(2);
  });
});
