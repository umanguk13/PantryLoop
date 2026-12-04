/**
 * Gateway CORS middleware (PL-002 task 5.1; R23, R38).
 *
 * Exact-match origin allowlist from CORS_ALLOWED_ORIGINS. No wildcard, no reflection of
 * unlisted origins. Allow-Origin and Allow-Credentials are set only on a match.
 * `Vary: Origin` is always set so caches never serve one origin's answer to another.
 * Mounting and middleware order are defined in task 10.1, not here.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";

/** Single source for the active-organization header name. */
export const ACTIVE_ORGANIZATION_HEADER = "X-Active-Organization-Id";

export const CORS_ALLOWED_REQUEST_HEADERS: readonly string[] = [
  "Authorization",
  "Content-Type",
  "x-correlation-id",
  ACTIVE_ORGANIZATION_HEADER,
  "Idempotency-Key",
  "Accept-Language",
  "X-Client-Platform",
];

export const CORS_EXPOSED_RESPONSE_HEADERS: readonly string[] = [
  "x-correlation-id",
  "Retry-After",
];

export const CORS_ALLOWED_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";

/** Parses a comma-separated origin list into a set of normalized origins. Wildcards are dropped. */
export function parseAllowedOrigins(
  raw: string | readonly string[] | undefined,
): ReadonlySet<string> {
  const items =
    raw === undefined ? [] : typeof raw === "string" ? raw.split(",") : raw;
  const origins = new Set<string>();
  for (const item of items) {
    const value = item.trim();
    if (value === "" || value.includes("*")) continue;
    try {
      const origin = new URL(value).origin;
      if (origin !== "null") origins.add(origin);
    } catch {
      // Invalid entries are ignored: fail closed.
    }
  }
  return origins;
}

export function cors(
  allowed: string | readonly string[] | undefined,
): RequestHandler {
  const allowlist = parseAllowedOrigins(allowed);
  return (req: Request, res: Response, next: NextFunction): void => {
    res.vary("Origin");
    const origin = req.header("origin");
    const isAllowed = origin !== undefined && allowlist.has(origin);

    if (isAllowed) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Expose-Headers",
        CORS_EXPOSED_RESPONSE_HEADERS.join(", "),
      );
    }

    if (req.method === "OPTIONS") {
      if (isAllowed) {
        res.setHeader("Access-Control-Allow-Methods", CORS_ALLOWED_METHODS);
        res.setHeader(
          "Access-Control-Allow-Headers",
          CORS_ALLOWED_REQUEST_HEADERS.join(", "),
        );
      }
      res.vary("Access-Control-Request-Headers");
      res.status(204).end();
      return;
    }
    next();
  };
}
