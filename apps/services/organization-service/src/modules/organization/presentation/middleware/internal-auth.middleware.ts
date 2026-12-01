import {
  requireServiceIdentity,
  type ServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import type { RequestHandler } from "express";

/** Audience every `/internal/v1` service token must carry (SEC-005). */
export const ORGANIZATION_SERVICE_AUDIENCE = "organization-service";

/**
 * Internal-route guard factory (SEC-005, FS-025, FS-026). Each route names the
 * scope(s) it needs; the audience is always this service. A token must be a
 * verified Service_Token: a user token (or no token) never passes, because the
 * verifier only accepts signed service identities. Missing, malformed or
 * expired tokens give 401 UNAUTHENTICATED; a valid token with the wrong
 * audience or a missing scope gives 403 FORBIDDEN.
 */
export function createInternalAuth(
  verifier: ServiceIdentityVerifier,
): (...scopes: readonly [string, ...string[]]) => RequestHandler {
  return (...scopes) => {
    if (scopes.length === 0 || scopes.some((scope) => scope.trim() === "")) {
      // Fail at wiring time: an internal route without a scope is a bug.
      throw new RangeError(
        "An internal route must require at least one scope.",
      );
    }
    return requireServiceIdentity(verifier, {
      audience: ORGANIZATION_SERVICE_AUDIENCE,
      scopes,
    });
  };
}

/**
 * Router-level fence for `/internal/v1`: requires a valid service token for
 * this audience on every path, even one that forgot a per-route scope guard.
 * Per-route scope guards from `createInternalAuth` then add scope checks.
 */
export function requireInternalAudience(
  verifier: ServiceIdentityVerifier,
): RequestHandler {
  return requireServiceIdentity(verifier, {
    audience: ORGANIZATION_SERVICE_AUDIENCE,
  });
}
