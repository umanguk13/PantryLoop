import type { NextFunction, Request, RequestHandler, Response } from "express";
import { setNoStore } from "../no-store.ts";

/**
 * Wraps an async handler so a rejection reaches the shared error handler. The returned handler is
 * synchronous, which keeps promise-returning code out of Express's callback type.
 */
export function handle(
  work: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    work(req, res).catch((error: unknown) => {
      next(error);
    });
  };
}

/**
 * Middleware form of `handle`: continues to the next handler when `check` resolves, and passes a rejection
 * to the error handler. Use for async authorization steps.
 */
export function guard(
  check: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    check(req, res).then(
      () => {
        next();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}

/** Marks every response of a router uncacheable (SEC-008 for internal routes, caller-specific reads elsewhere). */
export function noStoreMiddleware(): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction): void => {
    setNoStore(res);
    next();
  };
}
