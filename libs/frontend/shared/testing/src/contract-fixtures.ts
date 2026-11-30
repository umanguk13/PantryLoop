/**
 * Contract_Fixtures (Requirement 36.1), shaped from
 * docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md sections 1, 8, 13.1 and 17.
 *
 * PENDING / TEMPORARY: none of the `/api/v1/auth/*` or `/api/v1/me*` paths is in
 * apps/api-gateway/openapi.yaml yet (it only describes /health, /ready, /metrics and
 * /api/v1/organizations/ping). Every fixture here is therefore `pending`. The reconciliation
 * task (Requirement 36.3) validates them against the published OpenAPI description, and any
 * difference is recorded as a change request on PL-002 (Requirement 36.4).
 *
 * The error envelope shape is copied from libs/contracts/schemas/error-envelope.schema.json.
 * Backend code is not imported.
 */
import type { Membership } from "@pantryloop/frontend/shared/models";

export type FixtureStatus = "pending" | "published";

/** HTTP-level description of one recorded exchange. */
export interface FixtureResponse<TBody = unknown> {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: TBody;
}

export interface ContractFixture<TBody = unknown> {
  readonly id: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  /** `pending` while the path is absent from apps/api-gateway/openapi.yaml. */
  readonly status: FixtureStatus;
  /** Why it is TEMPORARY and which contract section it follows. */
  readonly source: string;
  readonly response: FixtureResponse<TBody>;
}

// TEMPORARY(contract: POST /api/v1/auth/session and /api/v1/auth/refresh response (not in apps/api-gateway/openapi.yaml; integration contract sections 8 and 13.1), reconcile: task 46)
/** TEMPORARY: `/auth/session` and `/auth/refresh` response, cookie mode (web). */
export interface SessionResponseBody {
  readonly accessToken: string;
  readonly tokenType: "Bearer";
  /** ISO 8601 UTC. */
  readonly expiresAt: string;
  /** Body mode only (capacitor, electron). */
  readonly refreshToken?: string;
}

// TEMPORARY(contract: GET /api/v1/me and POST /api/v1/me/active-organization response (not in apps/api-gateway/openapi.yaml; integration contract section 8), reconcile: task 46)
/** TEMPORARY: `/me` and `/me/active-organization` response. `activeOrganizationId` is null when unresolved. */
export interface MeResponseBody {
  readonly userId: string;
  readonly provider: string;
  readonly memberships: readonly Membership[];
  readonly activeOrganizationId: string | null;
}

export interface ErrorEnvelopeBody {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly correlationId: string;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

/** Requirement 19.3, in order. */
export const STABLE_ERROR_CODES = [
  "UNAUTHENTICATED",
  "TOKEN_EXPIRED",
  "FORBIDDEN",
  "ORGANIZATION_SUSPENDED",
  "NOT_FOUND",
  "VALIDATION_FAILED",
  "RATE_LIMITED",
  "PAYLOAD_TOO_LARGE",
  "UPSTREAM_UNAVAILABLE",
  "UPSTREAM_TIMEOUT",
  "AUTH_PROVIDER_UNAVAILABLE",
  "BAD_REQUEST",
  "INTERNAL_ERROR",
] as const;
export type StableErrorCode = (typeof STABLE_ERROR_CODES)[number];

const NO_STORE = {
  "cache-control": "no-store",
  "content-type": "application/json",
} as const;
const FIXTURE_CORRELATION_ID = "fixture-correlation-id";
const CONTRACT = "PL-001-PL-002-INTEGRATION-CONTRACT";
const TEMP = "TEMPORARY: path not yet in apps/api-gateway/openapi.yaml.";

export const FIXTURE_USER_ID = "00000000-0000-4000-8000-0000000000a1";
export const FIXTURE_ORG_ID_DONOR = "00000000-0000-4000-8000-0000000000b1";
export const FIXTURE_ORG_ID_NGO = "00000000-0000-4000-8000-0000000000b2";
export const FIXTURE_EXPIRES_AT = "2025-01-01T01:00:00.000Z";

const DONOR_MEMBERSHIP: Membership = {
  organizationId: FIXTURE_ORG_ID_DONOR,
  organizationType: "DONOR",
  role: "DONOR_ADMIN",
  organizationStatus: "VERIFIED",
};
const NGO_MEMBERSHIP: Membership = {
  organizationId: FIXTURE_ORG_ID_NGO,
  organizationType: "NGO",
  role: "NGO_STAFF",
  organizationStatus: "VERIFIED",
};

const sessionCookie: SessionResponseBody = {
  accessToken: "fixture-access-token",
  tokenType: "Bearer",
  expiresAt: FIXTURE_EXPIRES_AT,
};
const sessionBody: SessionResponseBody = {
  ...sessionCookie,
  refreshToken: "fixture-refresh-token",
};
const rotatedBody: SessionResponseBody = {
  ...sessionCookie,
  accessToken: "fixture-access-token-2",
  refreshToken: "fixture-refresh-token-2",
};

const meSingle: MeResponseBody = {
  userId: FIXTURE_USER_ID,
  provider: "supabase",
  memberships: [DONOR_MEMBERSHIP],
  activeOrganizationId: FIXTURE_ORG_ID_DONOR,
};
const meMulti: MeResponseBody = {
  userId: FIXTURE_USER_ID,
  provider: "supabase",
  memberships: [DONOR_MEMBERSHIP, NGO_MEMBERSHIP],
  activeOrganizationId: null,
};
const meSwitched: MeResponseBody = {
  ...meMulti,
  activeOrganizationId: FIXTURE_ORG_ID_NGO,
};

const ok = <T>(
  id: string,
  method: "GET" | "POST",
  path: string,
  body: T | undefined,
  status: number,
  extraHeaders: Record<string, string> = {},
  note = "",
): ContractFixture<T> => ({
  id,
  method,
  path,
  status: "pending",
  source: `${CONTRACT} ${note}${TEMP}`.trim(),
  response: {
    status,
    headers: { ...NO_STORE, ...extraHeaders },
    ...(body === undefined ? {} : { body }),
  },
});

export const SUCCESS_FIXTURES = {
  sessionCookieMode: ok(
    "auth.session.cookie",
    "POST",
    "/api/v1/auth/session",
    sessionCookie,
    200,
    {
      "set-cookie":
        "refresh=fixture; HttpOnly; Path=/api/v1/auth; SameSite=Lax",
    },
    "s13.1 cookie mode. ",
  ),
  sessionBodyMode: ok(
    "auth.session.body",
    "POST",
    "/api/v1/auth/session",
    sessionBody,
    200,
    {},
    "s13.1 body mode. ",
  ),
  refreshCookieMode: ok(
    "auth.refresh.cookie",
    "POST",
    "/api/v1/auth/refresh",
    { ...sessionCookie, accessToken: "fixture-access-token-2" },
    200,
    {
      "set-cookie":
        "refresh=fixture2; HttpOnly; Path=/api/v1/auth; SameSite=Lax",
    },
    "s13.1 cookie mode. ",
  ),
  refreshBodyMode: ok(
    "auth.refresh.body",
    "POST",
    "/api/v1/auth/refresh",
    rotatedBody,
    200,
    {},
    "s13.1 body mode, rotated refresh token. ",
  ),
  logout: ok<undefined>(
    "auth.logout",
    "POST",
    "/api/v1/auth/logout",
    undefined,
    204,
    {},
    "s2, s13.1. ",
  ),
  meSingleMembership: ok(
    "me.single",
    "GET",
    "/api/v1/me",
    meSingle,
    200,
    {},
    "s8. ",
  ),
  meMultipleMembershipsUnresolved: ok(
    "me.multi",
    "GET",
    "/api/v1/me",
    meMulti,
    200,
    {},
    "s8, activeOrganizationId null. ",
  ),
  activeOrganization: ok(
    "me.active-organization",
    "POST",
    "/api/v1/me/active-organization",
    meSwitched,
    200,
    {},
    "s1, s8. ",
  ),
} as const;

interface ErrorSpec {
  readonly status: number;
  readonly message: string;
  readonly details?: Record<string, unknown>;
  readonly headers?: Record<string, string>;
  readonly note: string;
}

const ERROR_SPECS: Readonly<Record<StableErrorCode, ErrorSpec>> = {
  UNAUTHENTICATED: {
    status: 401,
    message: "Authentication is required.",
    note: "s6",
  },
  TOKEN_EXPIRED: {
    status: 401,
    message: "The access token has expired.",
    note: "s6, new in PL-002",
  },
  FORBIDDEN: {
    status: 403,
    message: "You are not allowed to do this.",
    note: "s7",
  },
  ORGANIZATION_SUSPENDED: {
    status: 403,
    message: "Your organization is suspended.",
    note: "s7",
  },
  NOT_FOUND: {
    status: 404,
    message: "The resource was not found.",
    note: "s17",
  },
  VALIDATION_FAILED: {
    status: 400,
    message: "The request is invalid.",
    details: { issues: [{ path: "email", message: "Invalid email" }] },
    note: "s17, details.issues is { path, message }[] and never echoes values",
  },
  RATE_LIMITED: {
    status: 429,
    message: "Too many requests.",
    headers: { "retry-after": "30" },
    note: "s17, new in PL-002, Retry-After header",
  },
  PAYLOAD_TOO_LARGE: {
    status: 413,
    message: "The request could not be processed.",
    note: "s17",
  },
  UPSTREAM_UNAVAILABLE: {
    status: 503,
    message: "A required service is unavailable.",
    note: "s17",
  },
  UPSTREAM_TIMEOUT: {
    status: 504,
    message: "A required service timed out.",
    note: "s17",
  },
  AUTH_PROVIDER_UNAVAILABLE: {
    status: 503,
    message: "The sign-in provider is unavailable.",
    note: "s17, new in PL-002, session intact, client retries",
  },
  BAD_REQUEST: {
    status: 400,
    message: "The request could not be processed.",
    note: "s17",
  },
  INTERNAL_ERROR: {
    status: 500,
    message: "An unexpected error occurred.",
    note: "s17",
  },
};

export function errorEnvelope(
  code: string,
  message: string,
  correlationId: string = FIXTURE_CORRELATION_ID,
  details?: Record<string, unknown>,
): ErrorEnvelopeBody {
  return {
    error: {
      code,
      message,
      correlationId,
      ...(details === undefined ? {} : { details }),
    },
  };
}

/** One fixture per stable error code in Requirement 19.3. Served on any path. */
export const ERROR_FIXTURES: Readonly<
  Record<StableErrorCode, ContractFixture<ErrorEnvelopeBody>>
> = Object.fromEntries(
  STABLE_ERROR_CODES.map((code) => {
    const spec = ERROR_SPECS[code];
    const fixture: ContractFixture<ErrorEnvelopeBody> = {
      id: `error.${code}`,
      method: "GET",
      path: "*",
      status: "pending",
      source: `${CONTRACT} ${spec.note}. TEMPORARY: error codes not yet enumerated in apps/api-gateway/openapi.yaml.`,
      response: {
        status: spec.status,
        headers: {
          "content-type": "application/json",
          "x-correlation-id": FIXTURE_CORRELATION_ID,
          ...spec.headers,
        },
        body: errorEnvelope(
          code,
          spec.message,
          FIXTURE_CORRELATION_ID,
          spec.details,
        ),
      },
    };
    return [code, fixture];
  }),
) as Record<StableErrorCode, ContractFixture<ErrorEnvelopeBody>>;

export const ALL_FIXTURES: readonly ContractFixture[] = [
  ...Object.values(SUCCESS_FIXTURES),
  ...Object.values(ERROR_FIXTURES),
];

/** True while the fixture awaits reconciliation against the published OpenAPI description. */
export const isPending = (fixture: ContractFixture): boolean =>
  fixture.status === "pending";
