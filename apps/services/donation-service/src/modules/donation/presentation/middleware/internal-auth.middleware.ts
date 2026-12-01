import {
  forbidden,
  requireServiceIdentity,
  type ServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, Response } from "express";

/** Audience every `/internal/v1` token must carry. */
export const DONATION_SERVICE_AUDIENCE = "donation-service";

/**
 * Internal route scopes (SEC-005). The routes themselves land in task 15.
 * Each internal route passes the scopes it needs to `requireScopes`.
 */
export const INTERNAL_SCOPES = {
  read: "donation:read",
  /** Requirements internal route inventory: reservability and donation snapshots (FR-090, FR-091). */
  readReservability: "donation:read-reservability",
  readSnapshot: "donation:read-snapshot",
  readPrivateLocation: "donation:read-private-location",
  /**
   * Scope for the private-location internal read (FR-093, task 15.3). Product Owner named `location:read-private`.
   * PL-012 proposes `donation:read-private-location` (ACC-07). The scope register is open, see ADR-0002 (OD-14).
   */
  readLocationPrivate: "location:read-private",
} as const;

/**
 * True when the bearer token looks like a user (Supabase) access token. The
 * payload is decoded without verification and only to classify the token, never
 * to trust it. A user token on an internal route is a wrong credential type
 * (FS-023, 403), not a malformed service token (FS-024, 401).
 */
export function looksLikeUserToken(token: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return false;
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    );
    if (typeof payload !== "object" || payload === null) return false;
    const claims = payload as Record<string, unknown>;
    if ("caller" in claims) return false;
    const aud = claims["aud"];
    const audiences = Array.isArray(aud) ? aud : [aud];
    return (
      audiences.includes("authenticated") ||
      claims["role"] === "authenticated" ||
      claims["role"] === "anon"
    );
  } catch {
    return false;
  }
}

export interface InternalAuthOptions {
  /** `JwtServiceIdentityVerifier` in production, `InMemoryServiceIdentityVerifier` in tests. */
  readonly verifier: ServiceIdentityVerifier;
  readonly audience?: string;
}

/**
 * Build the guard factory for `/internal/v1`. Every route calls
 * `requireScopes(...)` with the scopes it needs, so audience and scope are
 * checked per route by `requireServiceIdentity`. A user token is rejected with
 * 403 `FORBIDDEN` before it reaches the verifier. Wrong audience and missing
 * scope give 403, expired, malformed and absent tokens give 401.
 */
export function createInternalAuth(options: InternalAuthOptions) {
  const audience = options.audience ?? DONATION_SERVICE_AUDIENCE;
  return {
    requireScopes(...scopes: readonly string[]) {
      const verifyService = requireServiceIdentity(options.verifier, {
        audience,
        scopes,
      });
      return (req: Request, res: Response, next: NextFunction): void => {
        const match = /^Bearer\s+(\S+)$/i.exec(
          req.header("authorization") ?? "",
        );
        if (match?.[1] && looksLikeUserToken(match[1])) {
          next(forbidden("The service is not allowed to call this endpoint."));
          return;
        }
        verifyService(req, res, next);
      };
    },
  };
}
