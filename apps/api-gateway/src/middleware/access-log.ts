/**
 * Gateway access log (PL-002 task 27.2; R63, N3, A1.D9).
 *
 * One structured `http.access` line per request, written when the response finishes.
 * Fields: method, route entry id, path template, status, durationMs, correlationId, rateClass,
 * userId (the opaque verified `sub`, only when authentication succeeded), and the authorization
 * decision (`accessMode`, `outcome`, `reasonCode`) when authz ran.
 *
 * The raw URL, query string, expanded path parameters, headers, bodies, tokens and contact
 * data are never read. The route is identified through the registry: an unmatched request logs
 * `routeId: "UNMATCHED"` and no path at all, so a probe path cannot reach the logs.
 */
import {
  ROUTE_TEMPLATE_LOCALS_KEY,
  correlationIdOf,
  identityOf,
} from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import {
  ROUTE_ENTRY_LOCALS_KEY,
  resolveRoute,
} from "../authorization/route-registry.ts";
import type { RouteEntry } from "../authorization/route-registry.ts";
import { normalizedPathOf } from "./path-normalization.ts";

export const AUTHZ_DECISION_LOCALS_KEY = "authzDecision";

export interface AuthorizationDecision {
  readonly accessMode: string;
  readonly outcome: "ALLOW" | "DENY";
  /** Stable error code on DENY (for example `FORBIDDEN`), `OK` on ALLOW. */
  readonly reasonCode: string;
}

export function recordAuthorizationDecision(
  res: Response,
  decision: AuthorizationDecision,
): void {
  res.locals[AUTHZ_DECISION_LOCALS_KEY] = decision;
}

function decisionOf(res: Response): AuthorizationDecision | undefined {
  const value: unknown = res.locals[AUTHZ_DECISION_LOCALS_KEY];
  return typeof value === "object" && value !== null
    ? (value as AuthorizationDecision)
    : undefined;
}

export interface AccessLogOptions {
  readonly logger: Logger;
  /** Route lookup. Defaults to the shared registry. */
  readonly resolve?: (
    method: string,
    normalizedPath: string,
  ) => RouteEntry | undefined;
  /** Monotonic clock in milliseconds. For tests. */
  readonly now?: () => number;
}

/** Path without query string or fragment, from the original URL. Never logged itself. */
function pathOnly(req: Request): string {
  const url = req.originalUrl;
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

export function accessLog(options: AccessLogOptions): RequestHandler {
  const resolve = options.resolve ?? resolveRoute;
  const now = options.now ?? ((): number => performance.now());
  return (req: Request, res: Response, next: NextFunction): void => {
    const start = now();
    // Method is captured now: it cannot change, but req.url is rewritten while mounted.
    const method = req.method;
    // Route template for every other log line (error handler, audit). Never the expanded path.
    try {
      res.locals[ROUTE_TEMPLATE_LOCALS_KEY] =
        resolve(method, normalizedPathOf(res) ?? pathOnly(req))?.pattern ??
        "UNMATCHED";
    } catch {
      res.locals[ROUTE_TEMPLATE_LOCALS_KEY] = "UNMATCHED";
    }
    res.once("finish", () => {
      try {
        const local: unknown = res.locals[ROUTE_ENTRY_LOCALS_KEY];
        const entry =
          typeof local === "object" && local !== null
            ? (local as RouteEntry)
            : resolve(method, normalizedPathOf(res) ?? pathOnly(req));
        const decision = decisionOf(res);
        const userId = identityOf(res)?.userId;
        options.logger.info("http.access", {
          method,
          routeId: entry?.id ?? "UNMATCHED",
          ...(entry !== undefined && { pathTemplate: entry.pattern }),
          ...(entry !== undefined && { rateClass: entry.rateClass }),
          status: res.statusCode,
          durationMs: Math.round(now() - start),
          correlationId: correlationIdOf(res),
          ...(userId !== undefined && { userId }),
          ...(decision !== undefined && {
            accessMode: decision.accessMode,
            outcome: decision.outcome,
            reasonCode: decision.reasonCode,
          }),
        });
      } catch {
        // Logging never affects the response.
      }
    });
    next();
  };
}
