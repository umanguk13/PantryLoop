/**
 * Web `SessionStrategy` (Requirements 16.1, 16.2, 4.7, 18.6; ADR-0008 decision 6).
 *
 * This is the one frontend file shaped around the Gateway's cookie-based refresh flow
 * (integration contract section 13.1, cookie mode):
 * - The refresh credential is an httpOnly cookie the browser holds. This file never reads or
 *   writes `document.cookie`, `localStorage`, `sessionStorage` or IndexedDB, and never touches a
 *   refresh token: a `refreshToken` field in a response body is dropped, not passed on.
 * - The access token is returned in a `SessionGrant` for the adapter to keep in memory. It is not
 *   stored here.
 * - Only the three Gateway auth endpoints are called, each with `credentials: "include"` and
 *   `X-Client-Platform: web`. No `@supabase/*` import: the web app never talks to Supabase.
 */
import {
  AUTH_ENDPOINT_PATHS,
  type AuthEndpointPath,
  type AuthTransport,
  type AuthTransportResponse,
} from "./auth-transport.ts";
import type { LoginCredentials } from "./auth-adapter.ts";
import type {
  SessionFailureCode,
  SessionGrant,
  SessionSecurityLevel,
  SessionStrategy,
  SessionStrategyResult,
} from "./session-strategy.ts";

const CLIENT_PLATFORM_HEADER = "X-Client-Platform";

/** Gateway error codes that mean "no answer from the sign-in path"; the credential is kept. */
const TRANSIENT_ERROR_CODES: ReadonlySet<string> = new Set([
  "UPSTREAM_UNAVAILABLE",
  "UPSTREAM_TIMEOUT",
  "AUTH_PROVIDER_UNAVAILABLE",
]);

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

const fail = (code: SessionFailureCode): SessionStrategyResult => ({
  ok: false,
  code,
});

function errorCode(response: AuthTransportResponse): string | undefined {
  const code = asRecord(asRecord(response.body)["error"])["code"];
  return typeof code === "string" ? code : undefined;
}

// TEMPORARY(contract: POST /api/v1/auth/session and /api/v1/auth/refresh response (not in apps/api-gateway/openapi.yaml; integration contract section 8), reconcile: task 46)
function toGrant(response: AuthTransportResponse): SessionStrategyResult {
  const body = asRecord(response.body);
  const accessToken = body["accessToken"];
  const expiresAt = body["expiresAt"];
  if (
    typeof accessToken !== "string" ||
    accessToken.length === 0 ||
    typeof expiresAt !== "string" ||
    Number.isNaN(Date.parse(expiresAt))
  ) {
    return fail("UNEXPECTED");
  }
  // Build the grant from the two known fields only, so nothing else (e.g. a refresh token) leaks.
  const grant: SessionGrant = { accessToken, expiresAt };
  return { ok: true, grant };
}

/** Failure mapping shared by the transient cases. */
function transientOrUnexpected(
  response: AuthTransportResponse,
): SessionFailureCode {
  const code = errorCode(response);
  if (
    (code !== undefined && TRANSIENT_ERROR_CODES.has(code)) ||
    response.status >= 502
  ) {
    return "NETWORK_ERROR";
  }
  return "UNEXPECTED";
}

export class WebCookieSessionStrategy implements SessionStrategy {
  readonly kind = "web-cookie" as const;
  readonly suspendsRenewalInBackground = false;

  constructor(private readonly transport: AuthTransport) {}

  async signIn(credentials: LoginCredentials): Promise<SessionStrategyResult> {
    const response = await this.call(AUTH_ENDPOINT_PATHS.session, {
      email: credentials.email,
      password: credentials.password,
    });
    if (response === undefined) return fail("NETWORK_ERROR");
    if (response.status === 200) return toGrant(response);
    if (response.status === 401) return fail("INVALID_CREDENTIALS");
    return fail(transientOrUnexpected(response));
  }

  /** Cookie mode: the browser holds the credential, so restoring is a refresh call. */
  async restore(): Promise<SessionStrategyResult> {
    const result = await this.refresh();
    if (
      !result.ok &&
      (result.code === "REFRESH_REJECTED" || result.code === "REFRESH_REUSED")
    ) {
      return fail("NO_SESSION");
    }
    return result;
  }

  async renew(): Promise<SessionStrategyResult> {
    return this.refresh();
  }

  async signOut(): Promise<void> {
    try {
      await this.call(AUTH_ENDPOINT_PATHS.logout, undefined);
    } catch {
      // Sign-out never rejects. The Gateway clears the cookie; there is nothing to clear here.
    }
  }

  /** Nothing script-accessible holds a credential, and script cannot clear the httpOnly cookie. */
  async clearCredentials(): Promise<void> {
    return;
  }

  async securityLevel(): Promise<SessionSecurityLevel> {
    return "httpOnlyCookie";
  }

  private async refresh(): Promise<SessionStrategyResult> {
    const response = await this.call(AUTH_ENDPOINT_PATHS.refresh, undefined);
    if (response === undefined) return fail("NETWORK_ERROR");
    if (response.status === 200) return toGrant(response);
    if (response.status === 401) {
      // The Gateway answers `UNAUTHENTICATED` for rejected, expired and reused credentials
      // (contract section 6). `details.reason` is an optional hint for reuse; absent, it is a rejection.
      const details = asRecord(
        asRecord(asRecord(response.body)["error"])["details"],
      );
      return fail(
        details["reason"] === "REFRESH_REUSED"
          ? "REFRESH_REUSED"
          : "REFRESH_REJECTED",
      );
    }
    return fail(transientOrUnexpected(response));
  }

  /** Returns `undefined` when no response arrived. */
  private async call(
    path: AuthEndpointPath,
    body: unknown,
  ): Promise<AuthTransportResponse | undefined> {
    try {
      return await this.transport.send({
        method: "POST",
        path,
        headers: { [CLIENT_PLATFORM_HEADER]: "web" },
        ...(body === undefined ? {} : { body }),
        credentials: "include",
      });
    } catch {
      return undefined;
    }
  }
}
