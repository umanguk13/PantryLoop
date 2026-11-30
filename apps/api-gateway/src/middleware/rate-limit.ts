/**
 * Gateway rate limiting and request body size limit (PL-002 task 6.1; R21, R22, R24, R40, S5).
 *
 * Fixed-window counters keyed by (routeClass, callerKey, window). Two route classes:
 * `general` and `sensitive`. When the counter store (Redis) fails, `general` traffic
 * proceeds with a logged warning and `sensitive` traffic is enforced by a per-instance
 * in-memory fixed-window limiter. Thresholds come from config; a class without a
 * configured policy is not limited (no invented defaults, OD-6).
 * Mounting and middleware order are defined in task 10.1, not here.
 */
import { createHash } from "node:crypto";
import { identityOf, rateLimited } from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import express from "express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { resolveRoute } from "../authorization/route-registry.ts";
import type { RouteEntry } from "../authorization/route-registry.ts";
import { normalizedPathOf } from "./path-normalization.ts";

export type RouteClass = "general" | "sensitive";

export interface RateLimitPolicy {
  readonly windowSeconds: number;
  readonly max: number;
}

export interface RateLimitPolicies {
  readonly general?: RateLimitPolicy | undefined;
  readonly sensitive?: RateLimitPolicy | undefined;
}

/**
 * Small Redis-like counter port. `increment` atomically adds one to the counter at `key`,
 * sets the key to expire after `ttlSeconds` when it is created, and returns the new count.
 * A Redis adapter implements it with INCR plus EXPIRE. It rejects when the store is unavailable.
 */
export interface RateLimitCounterStore {
  increment(key: string, ttlSeconds: number): Promise<number>;
}

/** Per-instance fixed-window counter. Used as the sensitive-class fallback and in tests. */
export class InMemoryCounterStore implements RateLimitCounterStore {
  private readonly counters = new Map<
    string,
    { count: number; expiresAtMs: number }
  >();

  private readonly nowMs: () => number;

  constructor(nowMs: () => number = Date.now) {
    this.nowMs = nowMs;
  }

  increment(key: string, ttlSeconds: number): Promise<number> {
    const now = this.nowMs();
    this.prune(now);
    const entry = this.counters.get(key);
    if (entry === undefined) {
      this.counters.set(key, {
        count: 1,
        expiresAtMs: now + ttlSeconds * 1000,
      });
      return Promise.resolve(1);
    }
    entry.count += 1;
    return Promise.resolve(entry.count);
  }

  /** Drop expired windows so the map stays bounded. */
  private prune(now: number): void {
    for (const [key, entry] of this.counters) {
      if (entry.expiresAtMs <= now) this.counters.delete(key);
    }
  }
}

const SENSITIVE_EXACT = new Set(["/api/v1/me/active-organization"]);
const SENSITIVE_PREFIXES = ["/api/v1/auth", "/api/v1/ai"];
const PICKUP_DETAILS = /^\/api\/v1\/reservations\/[^/]+\/pickup-details$/;
const ROUTE_DETAILS = /^\/api\/v1\/delivery-tasks\/[^/]+\/route-details$/;

const underPrefix = (path: string, prefix: string): boolean =>
  path === prefix || path.startsWith(`${prefix}/`);

/** Classifies a request path. Path normalization proper is task 20.2. */
export function classifyRoute(rawPath: string): RouteClass {
  const lowered = rawPath.toLowerCase();
  const path =
    lowered.length > 1 && lowered.endsWith("/")
      ? lowered.slice(0, -1)
      : lowered;
  if (
    SENSITIVE_EXACT.has(path) ||
    SENSITIVE_PREFIXES.some((prefix) => underPrefix(path, prefix)) ||
    PICKUP_DETAILS.test(path) ||
    ROUTE_DETAILS.test(path)
  ) {
    return "sensitive";
  }
  return "general";
}

/**
 * Client address for rate limiting (R50, A1.D5). With N trusted hops the address is the Nth
 * entry from the right of `X-Forwarded-For`; entries further left are client-controlled and
 * ignored. With zero hops, or fewer than N entries, the connection address is used.
 */
export function deriveClientAddress(
  connectionAddress: string | undefined,
  forwardedFor: string | readonly string[] | undefined,
  trustedProxyHops: number,
): string {
  const fallback = connectionAddress ?? "unknown";
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops <= 0) {
    return fallback;
  }
  const raw =
    forwardedFor === undefined
      ? ""
      : typeof forwardedFor === "string"
        ? forwardedFor
        : forwardedFor.join(",");
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length < trustedProxyHops) return fallback;
  return entries[entries.length - trustedProxyHops] ?? fallback;
}

const hashKey = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 32);

/**
 * Caller key: `userId` for an authenticated request, otherwise the derived client address.
 * It is hashed so keys and logs never hold the raw value, and the Authorization header is
 * never read, so no token reaches a key. The two namespaces cannot collide.
 */
export function callerKeyOf(
  req: Request,
  res: Response,
  trustedProxyHops = 0,
): string {
  const identity = identityOf(res);
  if (identity !== undefined) return hashKey(`user:${identity.userId}`);
  const address = deriveClientAddress(
    req.socket.remoteAddress,
    req.headers["x-forwarded-for"],
    trustedProxyHops,
  );
  return hashKey(`ip:${address}`);
}

export interface RateLimiterOptions {
  readonly policies: RateLimitPolicies;
  /** Primary counter store (Redis adapter). Omit to run on the in-memory fallback only. */
  readonly store?: RateLimitCounterStore | undefined;
  /** Per-instance fallback used for `sensitive` when the primary store fails. */
  readonly fallbackStore?: RateLimitCounterStore;
  readonly logger: Logger;
  readonly nowMs?: () => number;
  readonly callerKey?: (req: Request, res: Response) => string;
  /** Trusted reverse-proxy hops for X-Forwarded-For (R50). Default 0: header ignored. */
  readonly trustedProxyHops?: number | undefined;
  /** Route lookup. Defaults to the shared registry (`resolveRoute`). */
  readonly resolve?: (
    method: string,
    normalizedPath: string,
  ) => Pick<RouteEntry, "rateClass"> | undefined;
}

export function rateLimiter(options: RateLimiterOptions): RequestHandler {
  const nowMs = options.nowMs ?? Date.now;
  const fallback = options.fallbackStore ?? new InMemoryCounterStore(nowMs);
  const hops = options.trustedProxyHops ?? 0;
  const callerKey =
    options.callerKey ??
    ((req: Request, res: Response): string => callerKeyOf(req, res, hops));
  const resolve = options.resolve ?? resolveRoute;

  return (req: Request, res: Response, next: NextFunction): void => {
    // Class comes from the registry entry; an unmatched request is limited as `general`.
    const entry = resolve(req.method, normalizedPathOf(res) ?? req.path);
    const routeClass: RouteClass = entry?.rateClass ?? "general";
    const policy = options.policies[routeClass];
    if (policy === undefined) {
      next();
      return;
    }

    const nowSeconds = Math.floor(nowMs() / 1000);
    const window = Math.floor(nowSeconds / policy.windowSeconds);
    const retryAfterSeconds = Math.max(
      1,
      (window + 1) * policy.windowSeconds - nowSeconds,
    );
    const key = `rl:${routeClass}:${callerKey(req, res)}:${window}`;

    const count = async (): Promise<number | undefined> => {
      if (options.store !== undefined) {
        try {
          return await options.store.increment(key, policy.windowSeconds);
        } catch {
          options.logger.warn("Rate limit store unavailable", { routeClass });
        }
      }
      if (routeClass === "sensitive") {
        return fallback.increment(key, policy.windowSeconds);
      }
      return undefined; // general: fail open
    };

    count().then(
      (value) => {
        if (value !== undefined && value > policy.max) {
          res.setHeader("Retry-After", String(retryAfterSeconds));
          next(
            rateLimited("Too many requests. Try again later.", {
              retryAfterSeconds,
            }),
          );
          return;
        }
        next();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}

/**
 * JSON body size limit (R24) using Express's built-in parser option. An oversized body makes
 * body-parser raise a 413 error, which the shared errorHandler maps to PAYLOAD_TOO_LARGE.
 * `limitBytes` is the exact boundary: a body of that many bytes passes, one more is rejected.
 */
export function bodySizeLimit(limitBytes: number): RequestHandler {
  return express.json({ limit: limitBytes });
}
