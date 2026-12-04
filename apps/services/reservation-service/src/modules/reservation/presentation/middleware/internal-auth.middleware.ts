import {
  forbidden,
  requireServiceIdentity,
  type ServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, Response } from "express";

/** Audience every `/internal/v1` token must carry. */
export const RESERVATION_SERVICE_AUDIENCE = "reservation-service";

/**
 * Internal route scopes (SEC-005). Names are proposals pending OD-09 and
 * PL-002 cross-review.
 */
export const INTERNAL_SCOPES = {
  /** `GET /internal/v1/reservations/{donationId}/active` */
  readSnapshot: "reservation:read-snapshot",
} as const;

/**
 * True when the bearer token looks like a user (Supabase) access token. The
 * payload is decoded without verification and only to classify the token, never
 * to trust it. A user token on an internal route is a wrong credential type
 * (FS-015, 403), not a malformed service token (FS-016, 401).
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
 * Build the guard factory for `/internal/v1`. Each route calls
 * `requireScopes(...)` with the scopes it needs, so audience and scope are
 * checked per route by `requireServiceIdentity`. A user token is rejected with
 * 403 `FORBIDDEN` before it reaches the verifier. Wrong audience and missing
 * scope give 403, expired, malformed and absent tokens give 401.
 */
export function createInternalAuth(options: InternalAuthOptions) {
  const audience = options.audience ?? RESERVATION_SERVICE_AUDIENCE;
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
