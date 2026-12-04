/**
 * Path normalization and version check (PL-002 task 20.2; R42, R43, R2; design A1.D3).
 *
 * One normalized path string is produced per request and written back to the request, so
 * route lookup, policy evaluation and the downstream request all see the same spelling.
 * Task 28 mounts this middleware second, right after the correlation ID.
 */
import { AppError, notFound } from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";

const NOT_FOUND_MESSAGE = "The route was not found.";

/** The only version that has a route table (R42). */
const SUPPORTED_BASE = "/api/v1";

const badPath = () =>
  new AppError(400, "BAD_REQUEST", "The request path is not valid.");

/**
 * True when the path names `/internal` in any spelling: any case, percent-encoded (`%2f`,
 * `%69nternal`) or encoded several times. The path is decoded until it stops changing.
 * A malformed escape stops decoding and the last good form is checked, plus the raw form.
 * R2: this check runs before every other path check and answers 404.
 */
export function referencesInternal(rawPath: string): boolean {
  let current = rawPath;
  for (let i = 0; i < 10; i += 1) {
    const lower = current.toLowerCase().replaceAll("\\", "/");
    if (lower.includes("/internal")) return true;
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return /%25|%2f|%5c/i.test(current);
    }
    if (decoded === current) return false;
    current = decoded;
  }
  return true;
}

/** RFC 3986 unreserved characters: ALPHA, DIGIT, `-`, `.`, `_`, `~`. */
const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

/** Encoded `/`, `\` or NUL, and any second-level encoding of those or of `.`. */
const FORBIDDEN_ENCODED = /%(?:2f|5c|00)|%25(?:2e|2f|5c|00|25)/i;

/**
 * Normalize the pathname of a request target (no query string).
 * Order: R2 `/internal` check (404), then the R43 rejections (400), then one decoding pass
 * of unreserved characters, then the R42 version check (404).
 * Throws AppError. Returns the single path string to use from here on.
 */
export function normalizePath(rawPath: string): string {
  if (referencesInternal(rawPath)) throw notFound(NOT_FOUND_MESSAGE);

  if (!rawPath.startsWith("/")) throw badPath();
  if (rawPath.includes("\0") || rawPath.includes("\\")) throw badPath();
  // Every `%` must start a valid two-digit escape.
  if (/%(?![0-9A-Fa-f]{2})/.test(rawPath)) throw badPath();
  if (FORBIDDEN_ENCODED.test(rawPath)) throw badPath();
  // Rejects escape sequences that are not valid UTF-8. `%2f` and `%5c` are already gone.
  try {
    decodeURIComponent(rawPath);
  } catch {
    throw badPath();
  }

  // Decode unreserved characters once. Everything else keeps its escape, in upper case.
  const decoded = rawPath.replaceAll(
    /%([0-9A-Fa-f]{2})/g,
    (match, hex: string) => {
      const char = String.fromCharCode(Number.parseInt(hex, 16));
      return UNRESERVED.test(char) ? char : match.toUpperCase();
    },
  );

  if (decoded.includes("//")) throw badPath();
  for (const segment of decoded.split("/")) {
    if (segment === "." || segment === "..") throw badPath();
  }

  // R42: any `/api/` spelling that is not exactly `/api/v1` is unrouted. Case-sensitive for
  // the base, but a different-case `/API/...` is also refused so no router can match it.
  const underApi = /^\/api(?:\/|$)/i.test(decoded);
  if (underApi) {
    const inBase =
      decoded === SUPPORTED_BASE || decoded.startsWith(`${SUPPORTED_BASE}/`);
    if (!inBase) throw notFound(NOT_FOUND_MESSAGE);
  }
  return decoded;
}

/** Normalized path of the current request, set by the middleware. */
export function normalizedPathOf(res: Response): string | undefined {
  const value: unknown = res.locals["normalizedPath"];
  return typeof value === "string" ? value : undefined;
}

/**
 * Express middleware. Rejects or rewrites `req.url` and `req.originalUrl` to the normalized
 * path (query string unchanged) and stores it in `res.locals.normalizedPath`.
 */
export function pathNormalization(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const target = req.originalUrl;
      const queryAt = target.indexOf("?");
      const rawPath = queryAt === -1 ? target : target.slice(0, queryAt);
      const query = queryAt === -1 ? "" : target.slice(queryAt);
      const normalized = normalizePath(rawPath);
      res.locals["normalizedPath"] = normalized;
      req.url = normalized + query;
      req.originalUrl = normalized + query;
      next();
    } catch (error) {
      next(error);
    }
  };
}
