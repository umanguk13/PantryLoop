/**
 * Gateway security headers (PL-002 task 5.1; R23, R38).
 * HSTS is sent only when NODE_ENV=production. Mounting order is defined in task 10.1.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";

export const HSTS_VALUE = "max-age=31536000; includeSubDomains";

export function securityHeaders(
  nodeEnv: string | undefined = process.env["NODE_ENV"],
): RequestHandler {
  const production = nodeEnv === "production";
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (production) {
      res.setHeader("Strict-Transport-Security", HSTS_VALUE);
    }
    next();
  };
}
