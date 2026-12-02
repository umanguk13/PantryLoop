import {
  forbidden,
  requireServiceIdentity,
  type ServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, Response } from "express";

/** Audience every `/internal/v1` token must carry (SEC-003). */
export const MATCHING_SERVICE_AUDIENCE = "matching-service";

/**
 * Internal route scopes. Names match `libs/contracts/schemas/service-scopes.json`
 * (SC-06 and SC-07), which a test cross-checks. Each internal route passes the
 * scopes it needs to `requireScopes`.
 */
export const MATCHING_INTERNAL_SCOPES = {
  /** `POST /internal/v1/eligibility/evaluate` */
  evaluate: "matching:evaluate",
  /** `GET /internal/v1/match-policies/active` */
  readPolicy: "matching:read-policy",
} as const;

/**
 * True when the bearer token looks like a user (Supabase) access token. The
 * payload is decoded without verification and only to classify the token, never
 * to trust it. A user token on an internal route is a wrong credential type
 * (FS-010, 403), not a malformed service token (FS-011, 401).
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
 * Guard factory for `/internal/v1` (SEC-003, NFR-009). Every route calls
 * `requireScopes(...)` with the scopes it needs, so audience and scope are
 * checked per route by `requireServiceIdentity`. A user token is rejected with
 * 403 `FORBIDDEN` before it reaches the verifier. Wrong audience and missing
 * scope give 403 `FORBIDDEN` (FS-010). Expired, malformed, unknown and absent
 * tokens give 401 `UNAUTHENTICATED` (FS-011). The token is never logged.
 */
export function createInternalAuth(options: InternalAuthOptions) {
  const audience = options.audience ?? MATCHING_SERVICE_AUDIENCE;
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
