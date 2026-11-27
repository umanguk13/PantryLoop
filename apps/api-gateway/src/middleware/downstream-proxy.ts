import {
  AppError,
  CORRELATION_ID_HTTP_HEADER,
  correlationIdOf,
  notFound,
} from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import type { NextFunction, Request, Response } from "express";

/** One public prefix forwarded to one downstream service. */
export interface DownstreamRoute {
  /** Public path prefix, for example `/api/v1/organizations`. */
  readonly prefix: string;
  /** Downstream service name, used in logs only. */
  readonly service: string;
  /** Origin of the downstream service. Unset means the route answers 503. */
  readonly baseUrl: string | undefined;
}

export interface DownstreamProxyOptions {
  readonly routes: readonly DownstreamRoute[];
  readonly logger: Logger;
  readonly timeoutMs: number;
}

/** Request headers that are passed on. Everything else is dropped. */
const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "authorization",
] as const;

/** Response headers that are passed back. Length and encoding are recomputed. */
const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "etag",
  "retry-after",
  "content-language",
] as const;

const FORWARDED_METHODS = new Set(["GET", "HEAD"]);

const unavailable = () =>
  new AppError(
    503,
    "UPSTREAM_UNAVAILABLE",
    "The service is temporarily unavailable.",
  );

const timedOut = () =>
  new AppError(504, "UPSTREAM_TIMEOUT", "The service did not respond in time.");

const isTimeout = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "TimeoutError" || error.name === "AbortError");

/** Error code of the underlying network failure, safe to log (for example ECONNREFUSED). */
function causeCode(error: unknown): string {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === "string" ? cause.code : "UNKNOWN";
}

/**
 * Build the downstream URL, or return undefined when the request must not be forwarded.
 * The WHATWG parser resolves dot segments (including %2e%2e), so the checks run on the final
 * path. The result must stay on the downstream origin, stay under the public prefix and never
 * touch `/internal`. `/internal/v1` is not a public prefix, so it is never reachable this way.
 */
function targetUrl(route: DownstreamRoute, req: Request): URL | undefined {
  if (route.baseUrl === undefined) return undefined;
  const base = new URL(route.baseUrl);
  const target = new URL(req.originalUrl, base);
  if (target.origin !== base.origin) return undefined;
  const { pathname } = target;
  const underPrefix =
    pathname === route.prefix || pathname.startsWith(`${route.prefix}/`);
  if (!underPrefix) return undefined;
  const lower = pathname.toLowerCase();
  if (lower.includes("/internal") || lower.includes("%2finternal")) {
    return undefined;
  }
  return target;
}

/**
 * Minimal forwarding proxy. No domain logic: it maps a public prefix to a downstream
 * origin, sends the gateway correlation ID, and turns downstream failure into the
 * safe error envelope. GET and HEAD only for now. Authorization is forwarded as is,
 * never inspected and never logged.
 */
export function createDownstreamProxy(options: DownstreamProxyOptions) {
  const { routes, logger, timeoutMs } = options;

  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const route = routes.find(
      (r) => req.path === r.prefix || req.path.startsWith(`${r.prefix}/`),
    );
    if (route === undefined) {
      next();
      return;
    }
    try {
      if (!FORWARDED_METHODS.has(req.method)) {
        throw new AppError(
          405,
          "METHOD_NOT_ALLOWED",
          "The method is not allowed for this route.",
        );
      }
      if (route.baseUrl === undefined) throw unavailable();
      const target = targetUrl(route, req);
      if (target === undefined) throw notFound("The route was not found.");

      const headers = new Headers();
      for (const name of FORWARDED_REQUEST_HEADERS) {
        const value = req.header(name);
        if (value !== undefined) headers.set(name, value);
      }
      headers.set(CORRELATION_ID_HTTP_HEADER, correlationIdOf(res));

      const startedAt = Date.now();
      let upstream: globalThis.Response;
      try {
        upstream = await fetch(target, {
          method: req.method,
          headers,
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        logger.warn("Downstream call failed", {
          downstream: route.service,
          reason: isTimeout(error) ? "TIMEOUT" : causeCode(error),
        });
        throw isTimeout(error) ? timedOut() : unavailable();
      }
      let body: Buffer;
      try {
        body = Buffer.from(await upstream.arrayBuffer());
      } catch (error) {
        throw isTimeout(error) ? timedOut() : unavailable();
      }

      for (const name of FORWARDED_RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value !== null) res.setHeader(name, value);
      }
      logger.info("Request forwarded", {
        downstream: route.service,
        method: req.method,
        path: target.pathname,
        status: upstream.status,
        durationMs: Date.now() - startedAt,
      });
      res
        .status(upstream.status)
        .send(req.method === "HEAD" ? undefined : body);
    } catch (error) {
      next(error);
    }
  };
}
