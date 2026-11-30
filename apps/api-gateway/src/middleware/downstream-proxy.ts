import {
  AppError,
  CORRELATION_ID_HTTP_HEADER,
  correlationIdOf,
  isValidCorrelationId,
  ROUTE_TEMPLATE_LOCALS_KEY,
  notFound,
  upstreamInvalidResponse,
} from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import { validateErrorEnvelope } from "@pantryloop/contracts";
import type { NextFunction, Request, Response } from "express";
import { Readable } from "node:stream";
import { limitedBodyOf, payloadTooLarge } from "./body-limit.ts";
import { referencesInternal } from "./path-normalization.ts";
import { requestContextOf } from "./request-context.ts";

// One implementation lives in path-normalization.ts (task 20.2). Re-exported for existing callers.
export { referencesInternal };

/** One public prefix forwarded to one downstream service. */
export interface DownstreamRoute {
  /** Public path prefix, for example `/api/v1/organizations`. */
  readonly prefix: string;
  /** Downstream service name, used in logs only. */
  readonly service: string;
  /** Origin of the downstream service. Unset means the route answers 503. */
  readonly baseUrl: string | undefined;
  /**
   * Optional exact matcher for a route nested under another service's prefix (ADR-0002
   * exceptions). When set it decides the match, and `prefix` is the literal parent prefix
   * that the final path must still stay under. List such routes before their parent.
   */
  readonly pattern?: RegExp | undefined;
  /** Per-route upstream timeout in ms (R25). Falls back to the proxy-wide `timeoutMs`. */
  readonly timeoutMs?: number | undefined;
}

/** Timeout settings the resolver reads (R25, R52). Unset values are `undefined`. */
export interface TimeoutConfig {
  readonly UPSTREAM_TIMEOUT_MS: number;
  readonly UPSTREAM_TIMEOUT_GENERAL_MS?: number | undefined;
  readonly UPSTREAM_TIMEOUT_SENSITIVE_MS?: number | undefined;
  readonly UPSTREAM_TIMEOUT_AI_MS?: number | undefined;
  readonly UPSTREAM_TIMEOUT_UPLOAD_MS?: number | undefined;
}

/** The part of a registry entry the timeout resolver reads. */
export interface TimeoutEntry {
  readonly rateClass: "general" | "sensitive";
  readonly timeoutClass: "default" | "ai" | "upload";
}

/**
 * Downstream timeout in ms for one registry entry (R52, R25, A1.D5).
 * Order: the class value (`ai`, `upload`) when set, else the earlier per-rate-class override
 * (`UPSTREAM_TIMEOUT_GENERAL_MS`, `UPSTREAM_TIMEOUT_SENSITIVE_MS`) when set, else
 * `UPSTREAM_TIMEOUT_MS`. The `default` class has no value of its own.
 */
export function resolveTimeoutMs(
  entry: TimeoutEntry,
  config: TimeoutConfig,
): number {
  const classValue =
    entry.timeoutClass === "ai"
      ? config.UPSTREAM_TIMEOUT_AI_MS
      : entry.timeoutClass === "upload"
        ? config.UPSTREAM_TIMEOUT_UPLOAD_MS
        : undefined;
  const rateValue =
    entry.rateClass === "sensitive"
      ? config.UPSTREAM_TIMEOUT_SENSITIVE_MS
      : config.UPSTREAM_TIMEOUT_GENERAL_MS;
  return classValue ?? rateValue ?? config.UPSTREAM_TIMEOUT_MS;
}

export interface DownstreamProxyOptions {
  readonly routes: readonly DownstreamRoute[];
  /**
   * When set, decides the route (the registry entry that authz resolved for this method and
   * path) and `routes` is not searched. Returning undefined passes the request on.
   */
  readonly routeFor?: (res: Response) => DownstreamRoute | undefined;
  readonly logger: Logger;
  readonly timeoutMs: number;
  /**
   * R55 (proposal, OD-13). When true, a downstream body at status 400 or above that is not
   * the error envelope becomes 502 UPSTREAM_INVALID_RESPONSE. Off by default until OD-13 is
   * decided: the body is then passed through unchanged.
   */
  readonly invalidResponseEnabled?: boolean | undefined;
}

/**
 * Engineering limit (not a Product Owner value) for an error body that is validated.
 * A larger body cannot be a valid envelope (the schema bounds every field).
 */
export const MAX_VALIDATED_ERROR_BODY_BYTES = 65536;

/**
 * True when the body is a valid error envelope. Never throws and never reports the content.
 */
export function isErrorEnvelopeBody(body: Buffer): boolean {
  if (body.length === 0 || body.length > MAX_VALIDATED_ERROR_BODY_BYTES) {
    return false;
  }
  try {
    return validateErrorEnvelope(JSON.parse(body.toString("utf8"))).valid;
  } catch {
    return false;
  }
}

/**
 * Request headers that are passed on unchanged. Everything else is dropped.
 * `idempotency-key`, `accept-language` and the correlation ID are never interpreted here.
 */
const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "authorization",
  "idempotency-key",
] as const;

/** Trusted-context headers the gateway sets from the RequestContext (lower case). */
export const TRUSTED_USER_ID_HEADER = "x-user-id";
export const TRUSTED_ACTIVE_ORGANIZATION_HEADER = "x-active-organization-id";
export const TRUSTED_USER_ROLES_HEADER = "x-user-roles";

/**
 * Identity and trusted-context header names. Any inbound value is discarded. Matching is
 * case-insensitive. The `x-user-` and `x-auth-` families are included so a client cannot
 * smuggle a look-alike identity header.
 */
const TRUSTED_HEADER_NAMES: ReadonlySet<string> = new Set([
  TRUSTED_USER_ID_HEADER,
  TRUSTED_ACTIVE_ORGANIZATION_HEADER,
  TRUSTED_USER_ROLES_HEADER,
  "x-organization-id",
  "x-service-identity",
  "x-internal-token",
  "x-forwarded-user",
  "x-remote-user",
]);

export function isTrustedContextHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    TRUSTED_HEADER_NAMES.has(lower) ||
    lower.startsWith("x-user-") ||
    lower.startsWith("x-auth-")
  );
}

/** Inbound header bag, as Node exposes it. */
export type InboundHeaders = Readonly<
  Record<string, string | readonly string[] | undefined>
>;

/** The part of the RequestContext the header builder needs. */
export interface ForwardedContext {
  readonly userId: string | undefined;
  readonly activeOrganizationId: string | undefined;
  readonly roles: readonly string[];
}

function firstValue(
  value: string | readonly string[] | undefined,
): string | undefined {
  return typeof value === "string" ? value : value?.[0];
}

/**
 * Build the header set sent downstream. Pure function.
 * 1. Strip: inbound trusted-context and identity headers are discarded.
 * 2. Copy: only the allowlisted headers are passed through unchanged.
 * 3. Set: X-User-Id, X-Active-Organization-Id, X-User-Roles come from the context only.
 * Anonymous callers (no userId) get none of the three.
 */
export function buildForwardHeaders(input: {
  readonly inbound: InboundHeaders;
  readonly context: ForwardedContext | undefined;
  readonly correlationId: string;
}): Headers {
  const headers = new Headers();
  for (const [rawName, value] of Object.entries(input.inbound)) {
    const name = rawName.toLowerCase();
    if (isTrustedContextHeader(name)) continue;
    if (!(FORWARDED_REQUEST_HEADERS as readonly string[]).includes(name)) {
      continue;
    }
    const single = firstValue(value);
    if (single !== undefined) headers.set(name, single);
  }
  headers.set(CORRELATION_ID_HTTP_HEADER, input.correlationId);
  const { context } = input;
  if (context?.userId !== undefined) {
    headers.set(TRUSTED_USER_ID_HEADER, context.userId);
    if (context.activeOrganizationId !== undefined) {
      headers.set(
        TRUSTED_ACTIVE_ORGANIZATION_HEADER,
        context.activeOrganizationId,
      );
    }
    headers.set(TRUSTED_USER_ROLES_HEADER, context.roles.join(","));
  }
  return headers;
}

/**
 * Response header allowlist (R54). Everything else is dropped, including `Set-Cookie`,
 * `Server`, `X-Powered-By` and hop-by-hop headers. Length and encoding are recomputed.
 * `x-correlation-id` is handled separately because it is validated before it is copied.
 */
export const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "etag",
  "retry-after",
  "content-disposition",
] as const;

/** Location-disclosure endpoints (ADR-0002). Their responses must always be `no-store`. */
const LOCATION_DISCLOSURE_PATH =
  /^\/api\/v1\/(?:reservations|delivery-tasks)\/[^/]+\/(?:pickup-details|route-details)\/?$/;

export function isLocationDisclosurePath(pathname: string): boolean {
  return LOCATION_DISCLOSURE_PATH.test(pathname);
}

/** True when the directive list contains `no-store` as a whole token. */
function isNoStore(value: string | null): boolean {
  return (
    value !== null &&
    value
      .toLowerCase()
      .split(",")
      .some((directive) => directive.trim() === "no-store")
  );
}

/** Methods a domain route may need. Authorization per method stays with the owning service. */
const FORWARDED_METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);
const METHODS_WITH_BODY = new Set(["POST", "PUT", "PATCH"]);

/**
 * Re-serialize the JSON body that express.json already consumed. Returns undefined when
 * there is nothing to send. A request that carries a body the gateway did not parse (not
 * JSON) is refused, because its stream is unbounded here and would otherwise be dropped silently.
 */
function outboundBody(req: Request): string | undefined {
  if (!METHODS_WITH_BODY.has(req.method)) return undefined;
  const parsed: unknown = req.body;
  if (parsed !== undefined) return JSON.stringify(parsed);
  const length = req.headers["content-length"];
  const hasBody =
    req.headers["transfer-encoding"] !== undefined ||
    (length !== undefined && length !== "0");
  if (hasBody) {
    throw new AppError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "The request body must be JSON.",
    );
  }
  return undefined;
}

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
  if (referencesInternal(pathname)) return undefined;
  return target;
}

/**
 * Minimal forwarding proxy. No domain logic: it maps a public prefix to a downstream
 * origin, sends the gateway correlation ID, and turns downstream failure into the
 * safe error envelope. Authorization is forwarded as is,
 * never inspected and never logged.
 */
export function createDownstreamProxy(options: DownstreamProxyOptions) {
  const { routes, logger, timeoutMs } = options;
  const invalidResponseEnabled = options.invalidResponseEnabled === true;

  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const route =
      options.routeFor !== undefined
        ? options.routeFor(res)
        : routes.find((r) =>
            r.pattern !== undefined
              ? r.pattern.test(req.path)
              : req.path === r.prefix || req.path.startsWith(`${r.prefix}/`),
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
      // R2: checked before the route is configured, so configuration never changes the answer.
      if (referencesInternal(req.path))
        throw notFound("The route was not found.");
      if (route.baseUrl === undefined) throw unavailable();
      const target = targetUrl(route, req);
      if (target === undefined) throw notFound("The route was not found.");

      const headers = buildForwardHeaders({
        inbound: req.headers,
        context: requestContextOf(res),
        correlationId: correlationIdOf(res),
      });

      // Upload classes (R51): the body is forwarded as the unmodified, byte-counted stream.
      const limited = limitedBodyOf(res);
      let body: string | undefined;
      if (limited !== undefined) {
        const contentType = req.headers["content-type"];
        if (contentType !== undefined) headers.set("content-type", contentType);
        const contentLength = req.headers["content-length"];
        if (contentLength !== undefined) {
          headers.set("content-length", contentLength);
        }
      } else {
        body = outboundBody(req);
        if (body !== undefined) {
          // content-length is computed by fetch from the re-serialized string.
          headers.set("content-type", "application/json");
        }
      }

      const startedAt = Date.now();
      let upstream: globalThis.Response;
      try {
        upstream = await fetch(target, {
          method: req.method,
          headers,
          ...(limited !== undefined
            ? {
                body: Readable.toWeb(limited.stream) as ReadableStream,
                duplex: "half",
              }
            : body === undefined
              ? {}
              : { body }),
          redirect: "manual",
          signal: AbortSignal.timeout(route.timeoutMs ?? timeoutMs),
        } as RequestInit);
      } catch (error) {
        if (limited?.exceeded() === true) throw payloadTooLarge();
        logger.warn("Downstream call failed", {
          downstream: route.service,
          reason: isTimeout(error) ? "TIMEOUT" : causeCode(error),
        });
        throw isTimeout(error) ? timedOut() : unavailable();
      }
      let responseBody: Buffer;
      try {
        responseBody = Buffer.from(await upstream.arrayBuffer());
      } catch (error) {
        throw isTimeout(error) ? timedOut() : unavailable();
      }

      // R55 (behind flag): checked before any downstream header is copied. Only fixed
      // metadata is logged, never the body.
      if (
        invalidResponseEnabled &&
        upstream.status >= 400 &&
        req.method !== "HEAD" &&
        !isErrorEnvelopeBody(responseBody)
      ) {
        logger.warn("Downstream returned an invalid error response", {
          downstream: route.service,
          status: upstream.status,
        });
        throw upstreamInvalidResponse();
      }

      for (const name of FORWARDED_RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value !== null) res.setHeader(name, value);
      }
      const upstreamCorrelationId = upstream.headers.get(
        CORRELATION_ID_HTTP_HEADER,
      );
      if (isValidCorrelationId(upstreamCorrelationId)) {
        res.setHeader(CORRELATION_ID_HTTP_HEADER, upstreamCorrelationId);
      }
      // ADR-0002 / R30: disclosure responses are always no-store. The upstream value is
      // forwarded unchanged when it already is; a missing or weaker value is raised, never lowered.
      if (
        isLocationDisclosurePath(target.pathname) &&
        !isNoStore(upstream.headers.get("cache-control"))
      ) {
        res.setHeader("cache-control", "no-store");
      }
      // Never log the response body, headers or query string (R30, S4). Only fixed metadata.
      logger.info("Request forwarded", {
        downstream: route.service,
        method: req.method,
        // R63, A12: the route template, never expanded path parameters.
        path:
          typeof res.locals[ROUTE_TEMPLATE_LOCALS_KEY] === "string"
            ? res.locals[ROUTE_TEMPLATE_LOCALS_KEY]
            : "UNMATCHED",
        status: upstream.status,
        durationMs: Date.now() - startedAt,
      });
      res
        .status(upstream.status)
        .send(req.method === "HEAD" ? undefined : responseBody);
    } catch (error) {
      next(error);
    }
  };
}
