/**
 * Capacitor `SessionStrategy` (Requirements 16.3, 16.4; ADR-0008 decision 2, 6, 7).
 *
 * The refresh credential lives only in the injected `SecureStoragePort`, which the Capacitor
 * platform implementation backs with iOS Keychain or Android Keystore (OD-F8). This file:
 * - never imports `@capacitor/*`: the platform layer injects the port.
 * - never touches `@capacitor/preferences`, `localStorage`, `sessionStorage`, IndexedDB or cookies.
 * - persists only when the port reports `os-keystore`. Otherwise the credential stays in memory
 *   and the session ends with the process (`memoryOnly`).
 * - sends `X-Client-Platform: capacitor` and `credentials: "omit"`, and presents the stored
 *   credential in the body of refresh and logout, which is the only case in which the Gateway
 *   returns a credential in a body (ADR-0008 decision 7).
 * - returns only `accessToken` and `expiresAt` in a `SessionGrant`. The refresh credential never
 *   leaves this class except to the Gateway and the secure-storage port.
 */
import type { SecureStoragePort } from "@pantryloop/frontend/core/platform";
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

/** Key under which the refresh credential is stored. Matches the secure-storage key shape. */
export const CAPACITOR_REFRESH_CREDENTIAL_KEY = "auth.session-credential";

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

interface ParsedSession {
  readonly grant: SessionGrant;
  readonly refreshToken: string;
}

// TEMPORARY(contract: POST /api/v1/auth/session and /api/v1/auth/refresh body-mode response (not in apps/api-gateway/openapi.yaml; integration contract section 8), reconcile: task 46)
function parseSession(
  response: AuthTransportResponse,
): ParsedSession | undefined {
  const body = asRecord(response.body);
  const accessToken = body["accessToken"];
  const expiresAt = body["expiresAt"];
  const refreshToken = body["refreshToken"];
  if (
    typeof accessToken !== "string" ||
    accessToken.length === 0 ||
    typeof expiresAt !== "string" ||
    Number.isNaN(Date.parse(expiresAt)) ||
    typeof refreshToken !== "string" ||
    refreshToken.length === 0
  ) {
    return undefined;
  }
  // The grant is built from the two known fields only.
  return { grant: { accessToken, expiresAt }, refreshToken };
}

export class CapacitorKeychainSessionStrategy implements SessionStrategy {
  readonly kind = "capacitor-keychain" as const;
  /** Timers are unreliable in a backgrounded app; the adapter renews on foreground instead. */
  readonly suspendsRenewalInBackground = true;

  /** In-memory copy, so a session continues when the keystore cannot be written. */
  private refreshToken: string | undefined;
  private persistFailed = false;

  constructor(
    private readonly transport: AuthTransport,
    private readonly storage: SecureStoragePort,
  ) {}

  async signIn(credentials: LoginCredentials): Promise<SessionStrategyResult> {
    const response = await this.call(AUTH_ENDPOINT_PATHS.session, {
      email: credentials.email,
      password: credentials.password,
    });
    if (response === undefined) return fail("NETWORK_ERROR");
    if (response.status === 200) return this.accept(response);
    if (response.status === 401) return fail("INVALID_CREDENTIALS");
    return fail(transientOrUnexpected(response));
  }

  async restore(): Promise<SessionStrategyResult> {
    const token = await this.currentToken();
    if (token === undefined) return fail("NO_SESSION");
    const result = await this.refresh(token);
    if (
      !result.ok &&
      (result.code === "REFRESH_REJECTED" || result.code === "REFRESH_REUSED")
    ) {
      return fail("NO_SESSION");
    }
    return result;
  }

  async renew(): Promise<SessionStrategyResult> {
    const token = await this.currentToken();
    if (token === undefined) return fail("NO_SESSION");
    return this.refresh(token);
  }

  async signOut(): Promise<void> {
    try {
      const token = await this.currentToken();
      await this.call(
        AUTH_ENDPOINT_PATHS.logout,
        token === undefined ? undefined : { refreshToken: token },
      );
    } catch {
      // Sign-out never rejects. The credential is cleared below either way.
    }
    await this.clearCredentials();
  }

  async clearCredentials(): Promise<void> {
    this.refreshToken = undefined;
    this.persistFailed = false;
    try {
      await this.storage.remove(CAPACITOR_REFRESH_CREDENTIAL_KEY);
    } catch {
      // The port does not throw; this guards a faulty implementation.
    }
  }

  async securityLevel(): Promise<SessionSecurityLevel> {
    return this.storage.securityLevel === "os-keystore" && !this.persistFailed
      ? "osKeystore"
      : "memoryOnly";
  }

  private async refresh(token: string): Promise<SessionStrategyResult> {
    const response = await this.call(AUTH_ENDPOINT_PATHS.refresh, {
      refreshToken: token,
    });
    if (response === undefined) return fail("NETWORK_ERROR");
    if (response.status === 200) return this.accept(response);
    if (response.status === 401) {
      const details = asRecord(
        asRecord(asRecord(response.body)["error"])["details"],
      );
      // The stored credential is spent or rejected, so it is removed before reporting.
      await this.clearCredentials();
      return fail(
        details["reason"] === "REFRESH_REUSED"
          ? "REFRESH_REUSED"
          : "REFRESH_REJECTED",
      );
    }
    return fail(transientOrUnexpected(response));
  }

  /** Stores the rotated credential and returns the grant without it. */
  private async accept(
    response: AuthTransportResponse,
  ): Promise<SessionStrategyResult> {
    const parsed = parseSession(response);
    if (parsed === undefined) return fail("UNEXPECTED");
    this.refreshToken = parsed.refreshToken;
    await this.persist(parsed.refreshToken);
    return { ok: true, grant: parsed.grant };
  }

  private async persist(token: string): Promise<void> {
    this.persistFailed = false;
    if (this.storage.securityLevel !== "os-keystore") return;
    const result = await this.storage.set(
      CAPACITOR_REFRESH_CREDENTIAL_KEY,
      token,
    );
    if (result.status !== "ok") this.persistFailed = true;
  }

  private async currentToken(): Promise<string | undefined> {
    if (this.refreshToken !== undefined) return this.refreshToken;
    if (this.storage.securityLevel !== "os-keystore") return undefined;
    const stored = await this.storage.get(CAPACITOR_REFRESH_CREDENTIAL_KEY);
    if (stored.status === "ok" && stored.value) {
      this.refreshToken = stored.value;
      return stored.value;
    }
    return undefined;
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
        headers: { [CLIENT_PLATFORM_HEADER]: "capacitor" },
        ...(body === undefined ? {} : { body }),
        credentials: "omit",
      });
    } catch {
      return undefined;
    }
  }
}
