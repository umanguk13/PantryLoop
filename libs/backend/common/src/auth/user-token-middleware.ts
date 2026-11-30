/**
 * User token middleware (PL-002 task 3.2, R33, R8, R9, R10).
 *
 * Each service re-validates the user token itself and does not rely on the gateway
 * alone. The verified identity is placed on `res.locals.identity`. The token is
 * never logged or echoed.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import {
  authProviderUnavailable,
  tokenExpired,
  unauthorized,
} from "../errors.ts";
import {
  AuthProviderUnavailableError,
  isAuthFailure,
} from "./auth-provider.ts";
import type { AuthProvider, VerifiedIdentity } from "./auth-provider.ts";

export const IDENTITY_LOCALS_KEY = "identity";

const BEARER = /^Bearer[ \t]+([^\s]+)$/i;

/**
 * Returns the bearer token from an Authorization header value, or `undefined` for a
 * missing, empty, malformed or non-Bearer value.
 */
export function extractBearerToken(
  header: string | string[] | undefined,
): string | undefined {
  if (typeof header !== "string") return undefined;
  const match = BEARER.exec(header.trim());
  return match?.[1];
}

/** The identity attached by `userTokenMiddleware`, if any. */
export function identityOf(res: Response): VerifiedIdentity | undefined {
  const value: unknown = res.locals[IDENTITY_LOCALS_KEY];
  return value === undefined ? undefined : (value as VerifiedIdentity);
}

export function userTokenMiddleware(provider: AuthProvider): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const token = extractBearerToken(req.headers.authorization);
    if (token === undefined) {
      next(unauthorized());
      return;
    }
    provider.verifyAccessToken(token).then(
      (result) => {
        if (isAuthFailure(result)) {
          next(result.reason === "expired" ? tokenExpired() : unauthorized());
          return;
        }
        res.locals[IDENTITY_LOCALS_KEY] = result;
        next();
      },
      (error: unknown) => {
        next(
          error instanceof AuthProviderUnavailableError
            ? authProviderUnavailable()
            : error,
        );
      },
    );
  };
}
