/**
 * Gateway AuthN middleware (PL-002 task 3.1; R4, R8, R9, R10, R32, N1).
 *
 * A thin composition over the shared `userTokenMiddleware`, so the gateway and every
 * service use the same bearer extraction and verification. On success the
 * `VerifiedIdentity` is on `res.locals.identity`. Failures go to the error handler as
 * UNAUTHENTICATED (401), TOKEN_EXPIRED (401) or AUTH_PROVIDER_UNAVAILABLE (503).
 *
 * `requiresAuth` is the route policy hook. It returns false for public routes, which
 * skip verification and receive no identity. The default requires auth (default deny).
 * Mounting and middleware order are defined in task 10.1, not here.
 */
import { AppError, userTokenMiddleware } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";

export interface AuthnOptions {
  readonly requiresAuth?: (req: Request) => boolean;
  /** Best-effort audit hook for 401 failures (R28). Never affects the response. */
  readonly onAuthFailure?: (
    req: Request,
    res: Response,
    reasonCode: string,
  ) => void;
}

export function authn(
  provider: AuthProvider,
  options: AuthnOptions = {},
): RequestHandler {
  const verify = userTokenMiddleware(provider);
  const requiresAuth = options.requiresAuth ?? (() => true);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!requiresAuth(req)) {
      next();
      return;
    }
    verify(req, res, (error?: unknown) => {
      if (error instanceof AppError && error.status === 401) {
        try {
          options.onAuthFailure?.(req, res, error.code);
        } catch {
          // audit is best effort
        }
      }
      next(error);
    });
  };
}
