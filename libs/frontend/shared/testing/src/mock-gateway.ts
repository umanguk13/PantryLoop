/**
 * Mock gateway request handlers (Requirement 36.1). Transport-agnostic: a test adapter
 * (fetch stub, Angular HttpTestingController, Playwright route) calls `handle` and relays
 * the returned response. Behaviour follows the integration contract sections 1, 6, 7, 8
 * and 13.1. Every route is published in apps/api-gateway/openapi.yaml; its fixtures are validated by
 * `pnpm validate:fixtures`.
 */
import {
  ERROR_FIXTURES,
  SUCCESS_FIXTURES,
  type ContractFixture,
  type FixtureResponse,
  type MeResponseBody,
  type StableErrorCode,
} from "./contract-fixtures.ts";

export interface MockGatewayRequest {
  readonly method: string;
  readonly path: string;
  /** Header names are matched case-insensitively. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

export interface MockGateway {
  handle(request: MockGatewayRequest): FixtureResponse;
  /** Make the next request fail with the fixture for `code`, then clear. */
  failNext(code: StableErrorCode): void;
  /** Requests seen, in order, for assertions. */
  readonly requests: readonly MockGatewayRequest[];
}

export const MOCK_VALID_EMAIL = "donor@example.test";
export const MOCK_VALID_PASSWORD = "correct-horse-battery";

const header = (
  request: MockGatewayRequest,
  name: string,
): string | undefined => {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(request.headers ?? {})) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

const respond = (fixture: ContractFixture): FixtureResponse => fixture.response;
const fail = (code: StableErrorCode): FixtureResponse =>
  ERROR_FIXTURES[code].response;

const bodyMode = (request: MockGatewayRequest): boolean => {
  const platform = header(request, "x-client-platform");
  return platform === "capacitor" || platform === "electron";
};

export function createMockGateway(): MockGateway {
  const requests: MockGatewayRequest[] = [];
  let queued: StableErrorCode | undefined;

  const authorized = (request: MockGatewayRequest): boolean =>
    /^Bearer\s+\S+/.test(header(request, "authorization") ?? "");

  const handle = (request: MockGatewayRequest): FixtureResponse => {
    requests.push(request);
    if (queued !== undefined) {
      const code = queued;
      queued = undefined;
      return fail(code);
    }
    const route = `${request.method.toUpperCase()} ${request.path}`;
    const body = asRecord(request.body);
    switch (route) {
      case "POST /api/v1/auth/session":
        if (
          body["email"] !== MOCK_VALID_EMAIL ||
          body["password"] !== MOCK_VALID_PASSWORD
        ) {
          return fail("UNAUTHENTICATED");
        }
        return respond(
          bodyMode(request)
            ? SUCCESS_FIXTURES.sessionBodyMode
            : SUCCESS_FIXTURES.sessionCookieMode,
        );
      case "POST /api/v1/auth/refresh":
        if (bodyMode(request)) {
          return typeof body["refreshToken"] === "string" &&
            body["refreshToken"].length > 0
            ? respond(SUCCESS_FIXTURES.refreshBodyMode)
            : fail("UNAUTHENTICATED");
        }
        return respond(SUCCESS_FIXTURES.refreshCookieMode);
      case "POST /api/v1/auth/logout":
        return respond(SUCCESS_FIXTURES.logout);
      case "GET /api/v1/me":
        if (!authorized(request)) return fail("UNAUTHENTICATED");
        return respond(
          header(request, "x-active-organization-id") === undefined
            ? SUCCESS_FIXTURES.meSingleMembership
            : SUCCESS_FIXTURES.meMultipleMembershipsUnresolved,
        );
      case "POST /api/v1/me/active-organization": {
        if (!authorized(request)) return fail("UNAUTHENTICATED");
        const me = SUCCESS_FIXTURES.activeOrganization.response
          .body as MeResponseBody;
        const requested = body["organizationId"];
        // Contract s1: a non-member organization gets FORBIDDEN, never a silent fallback.
        if (
          typeof requested !== "string" ||
          !me.memberships.some((m) => m.organizationId === requested)
        ) {
          return fail("FORBIDDEN");
        }
        return {
          ...SUCCESS_FIXTURES.activeOrganization.response,
          body: { ...me, activeOrganizationId: requested },
        };
      }
      default:
        return fail("NOT_FOUND");
    }
  };

  return {
    handle,
    failNext(code) {
      queued = code;
    },
    requests,
  };
}
