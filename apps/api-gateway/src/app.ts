import {
  AuthProviderUnavailableError,
  JwksAuthProvider,
  ServiceIdentitySigner,
  correlationIdMiddleware,
  createHealthRouter,
  createMetricsRouter,
  errorHandler,
  metricsMiddleware,
  notFoundHandler,
} from "@pantryloop/backend-common";
import type {
  AuthProvider,
  DependencyCheck,
  Logger,
  MetricsRegistry,
} from "@pantryloop/backend-common";
import express from "express";
import type { Express, Request } from "express";
import { HttpSupabaseAuthClient } from "./auth/supabase-auth-client.ts";
import type { SupabaseAuthClient } from "./auth/supabase-auth-client.ts";
import { OrganizationContextResolver } from "./authorization/organization-context.ts";
import {
  ROUTE_REGISTRY,
  resolveRoute,
  routeEntryOf,
} from "./authorization/route-registry.ts";
import type {
  DownstreamServiceName,
  RouteEntry,
} from "./authorization/route-registry.ts";
import { OrganizationTokenIssuer } from "./clients/organization-token-issuer.ts";
import {
  HttpOrganizationServiceClient,
  StubOrganizationServiceClient,
  upstreamUnavailable,
} from "./clients/organization-service-client.ts";
import type {
  MembershipSnapshot,
  OrganizationServiceClient,
} from "./clients/organization-service-client.ts";
import type { ServiceConfig } from "./config/config.ts";
import { AuditEmitter, LogAuditPublisher } from "./audit/audit-emitter.ts";
import type { AuditPublisher } from "./audit/audit-emitter.ts";
import { accessLog } from "./middleware/access-log.ts";
import { authn } from "./middleware/authn.ts";
import { authz } from "./middleware/authz.ts";
import {
  bodyLimit,
  isStreamedBodyClass,
  resolveBodyLimits,
} from "./middleware/body-limit.ts";
import { cors } from "./middleware/cors.ts";
import {
  createDownstreamProxy,
  resolveTimeoutMs,
} from "./middleware/downstream-proxy.ts";
import type { DownstreamRoute } from "./middleware/downstream-proxy.ts";
import {
  InMemoryCounterStore,
  bodySizeLimit,
  rateLimiter,
} from "./middleware/rate-limit.ts";
import type {
  RateLimitCounterStore,
  RateLimitPolicies,
} from "./middleware/rate-limit.ts";
import { pathNormalization } from "./middleware/path-normalization.ts";
import { requestContext } from "./middleware/request-context.ts";
import { securityHeaders } from "./middleware/security-headers.ts";
import { authRoutes } from "./routes/auth.ts";
import { meRoutes } from "./routes/me.ts";

/**
 * Fallback JSON body limit in bytes, used only when BODY_LIMIT_DEFAULT_BYTES is unset.
 * This equals Express's own built-in default (100kb). It is a PROPOSAL, not a decided
 * product value: the Product Owner sets the real limit through BODY_LIMIT_DEFAULT_BYTES (R24).
 */
export const FALLBACK_JSON_BODY_LIMIT_BYTES = 102_400;

export interface AppDependencies {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly checks: readonly DependencyCheck[];
  /** True once shutdown started, so /ready fails and the load balancer drains traffic. */
  readonly isShuttingDown: () => boolean;
  readonly checkTimeoutMs?: number;
  /** Token verifier. Defaults to a JwksAuthProvider built from config, else a fail-closed provider. */
  readonly authProvider?: AuthProvider;
  /** Membership source. See `buildOrganizationClient` for the default. */
  readonly organizationServiceClient?: OrganizationServiceClient;
  /** Supabase Auth port for /api/v1/auth. Defaults to the HTTP client when SUPABASE_URL and key are set. */
  readonly supabaseAuthClient?: SupabaseAuthClient;
  /** Rate limit counter store. Defaults to in-memory (no Redis client package exists yet). */
  readonly rateLimitStore?: RateLimitCounterStore;
  /**
   * R67 (OD-15, proposal). When true, a request that matches a `sensitive` registry entry reads
   * the membership snapshot from the Organization Service instead of the TTL cache.
   * Defaults to false (cached read).
   */
  readonly freshMembershipOnSensitive?: boolean;
  /** Audit sink. Defaults to the structured-log fallback (RabbitMQ publisher is task 25.1). */
  readonly auditPublisher?: AuditPublisher;
}

/** Fails closed: every verification reports the provider as unavailable (503). */
const unconfiguredAuthProvider: AuthProvider = {
  verifyAccessToken: () => Promise.reject(new AuthProviderUnavailableError()),
};

export function buildAuthProvider(config: ServiceConfig): AuthProvider {
  if (
    config.SUPABASE_JWKS_URL === undefined ||
    config.SUPABASE_JWT_ISSUER === undefined ||
    config.SUPABASE_JWT_AUDIENCE === undefined ||
    config.JWT_ALGORITHMS_ALLOWED === undefined ||
    config.JWKS_CACHE_TTL_SECONDS === undefined
  ) {
    return unconfiguredAuthProvider;
  }
  return new JwksAuthProvider({
    jwksUrl: config.SUPABASE_JWKS_URL,
    issuer: config.SUPABASE_JWT_ISSUER,
    audience: config.SUPABASE_JWT_AUDIENCE,
    algorithms: config.JWT_ALGORITHMS_ALLOWED,
    clockSkewSeconds: config.JWT_CLOCK_SKEW_SECONDS ?? 0,
    cacheTtlSeconds: config.JWKS_CACHE_TTL_SECONDS,
    nodeEnv: config.NODE_ENV,
    ...(config.JWKS_REFRESH_MIN_INTERVAL_SECONDS !== undefined && {
      minRefreshIntervalSeconds: config.JWKS_REFRESH_MIN_INTERVAL_SECONDS,
    }),
    ...(config.JWKS_FETCH_TIMEOUT_MS !== undefined && {
      fetchTimeoutMs: config.JWKS_FETCH_TIMEOUT_MS,
    }),
  });
}

/** Fails closed: membership is unknown, so every request that needs it gets 503. */
const unavailableOrganizationClient: OrganizationServiceClient = {
  getMembershipSnapshot: (): Promise<MembershipSnapshot> =>
    Promise.reject(upstreamUnavailable()),
};

/**
 * Chooses the membership source. Http client when ORGANIZATION_SERVICE_URL, a service
 * identity private key and INTERNAL_TOKEN_TTL_SECONDS are all configured. Otherwise the
 * in-memory stub outside production (empty memberships), and a fail-closed client in production.
 */
export function buildOrganizationClient(
  config: ServiceConfig,
  logger: Logger,
): OrganizationServiceClient {
  const {
    ORGANIZATION_SERVICE_URL: baseUrl,
    SERVICE_IDENTITY_PRIVATE_KEY: privateKeyPem,
    INTERNAL_TOKEN_TTL_SECONDS: ttl,
  } = config;
  if (
    baseUrl !== undefined &&
    privateKeyPem !== undefined &&
    ttl !== undefined
  ) {
    const issuer = new OrganizationTokenIssuer({
      signer: new ServiceIdentitySigner({ privateKeyPem }),
      ttlSeconds: ttl,
    });
    return new HttpOrganizationServiceClient({
      baseUrl,
      timeoutMs: config.UPSTREAM_TIMEOUT_MS,
      logger,
      serviceToken: () => issuer.issue(),
    });
  }
  return config.NODE_ENV === "production"
    ? unavailableOrganizationClient
    : new StubOrganizationServiceClient();
}

function buildRateLimitPolicies(config: ServiceConfig): RateLimitPolicies {
  const policy = (
    windowSeconds: number | undefined,
    max: number | undefined,
  ) =>
    windowSeconds === undefined || max === undefined
      ? undefined
      : { windowSeconds, max };
  return {
    general: policy(
      config.RATE_LIMIT_GENERAL_WINDOW_SECONDS,
      config.RATE_LIMIT_GENERAL_MAX,
    ),
    sensitive: policy(
      config.RATE_LIMIT_SENSITIVE_WINDOW_SECONDS,
      config.RATE_LIMIT_SENSITIVE_MAX,
    ),
  };
}

function buildDownstreamRoutes(
  config: ServiceConfig,
): ReadonlyMap<RouteEntry, DownstreamRoute> {
  const baseUrls: Record<DownstreamServiceName, string | undefined> = {
    "organization-service": config.ORGANIZATION_SERVICE_URL,
    "donation-service": config.DONATION_SERVICE_URL,
    "matching-service": config.MATCHING_SERVICE_URL,
    "reservation-service": config.RESERVATION_SERVICE_URL,
    "fulfillment-service": config.FULFILLMENT_SERVICE_URL,
    "notification-service": config.NOTIFICATION_SERVICE_URL,
    "impact-service": config.IMPACT_SERVICE_URL,
    "ai-intelligence-service": config.AI_INTELLIGENCE_SERVICE_URL,
  };
  // Default-deny: only registry entries are proxied. One downstream route per entry, so the
  // proxy forwards to the owner of the entry authz resolved (same method and path, A1.D2).
  const routes = new Map<RouteEntry, DownstreamRoute>();
  for (const entry of ROUTE_REGISTRY) {
    if (entry.owner === "gateway") continue;
    routes.set(entry, {
      prefix: literalPrefix(entry.pattern),
      service: entry.owner,
      baseUrl: baseUrls[entry.owner],
      timeoutMs: resolveTimeoutMs(entry, config),
    });
  }
  return routes;
}

/** The leading literal segments of a registry pattern, before the first `{param}` or `**`. */
function literalPrefix(pattern: string): string {
  const literal: string[] = [];
  for (const segment of pattern.split("/").filter((s) => s.length > 0)) {
    if (segment === "**" || segment.startsWith("{")) break;
    literal.push(segment);
  }
  return `/${literal.join("/")}`;
}

/**
 * Middleware order (PL-002 Amendment A1, task 28, design A1.D2) is defined here and only here:
 * correlation ID, access log and metrics (observers, so rejected requests are recorded too),
 * path normalization, CORS and security headers, health/metrics, rate limiter by registry class
 * (unmatched requests count as `general`), JSON body for gateway-owned routes, auth routes
 * (PUBLIC, no authn), authn (skipped for PUBLIC), request context, /me routes, authz (unmatched
 * requests get 404 here), body limit (JSON for default-class routes, byte-counted stream for
 * upload classes), streaming proxy with timeout class.
 *
 * Every step resolves the route with the pure `resolveRoute` over the one normalized path, so
 * they cannot disagree. The JSON body of a proxied route is read only after authz, so an
 * unauthorized caller cannot make the Gateway read a body.
 */
export function createApp(deps: AppDependencies): Express {
  const { config, logger, metrics } = deps;
  const app = express();
  app.disable("x-powered-by");
  app.use(correlationIdMiddleware());
  app.use(accessLog({ logger }));
  app.use(metricsMiddleware(metrics));
  app.use(pathNormalization());
  app.use(cors(config.CORS_ALLOWED_ORIGINS));
  app.use(securityHeaders(config.NODE_ENV));
  app.use(
    createHealthRouter({
      serviceName: config.SERVICE_NAME,
      checks: deps.checks,
      isShuttingDown: deps.isShuttingDown,
      ...(deps.checkTimeoutMs === undefined
        ? {}
        : { checkTimeoutMs: deps.checkTimeoutMs }),
    }),
  );
  app.use(createMetricsRouter(metrics, { enabled: config.METRICS_ENABLED }));

  // R41: every auth response is uncacheable, including 429 and body-parser errors that
  // are produced before the auth router runs.
  app.use("/api/v1/auth", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.use(
    rateLimiter({
      policies: buildRateLimitPolicies(config),
      trustedProxyHops: config.TRUSTED_PROXY_HOPS,
      // In-memory because no Redis client package is installed yet. Per-instance only.
      store: deps.rateLimitStore ?? new InMemoryCounterStore(),
      logger,
    }),
  );
  const defaultBodyBytes =
    config.BODY_LIMIT_DEFAULT_BYTES ?? FALLBACK_JSON_BODY_LIMIT_BYTES;
  const jsonParser = bodySizeLimit(defaultBodyBytes);
  // Gateway-owned routes handle their own bodies before authz runs.
  app.use(["/api/v1/auth", "/api/v1/me"], jsonParser);

  // Auth routes talk to Supabase themselves and need no verified identity.
  const supabase =
    deps.supabaseAuthClient ??
    (config.SUPABASE_URL !== undefined && config.SUPABASE_ANON_KEY !== undefined
      ? new HttpSupabaseAuthClient({
          supabaseUrl: config.SUPABASE_URL,
          anonKey: config.SUPABASE_ANON_KEY,
          logger,
        })
      : undefined);
  if (supabase !== undefined) {
    app.use(
      "/api/v1/auth",
      authRoutes({
        supabase,
        allowedOrigins: config.CORS_ALLOWED_ORIGINS,
        cookieName: config.AUTH_REFRESH_COOKIE_NAME,
        sameSite: config.AUTH_COOKIE_SAME_SITE,
        secureCookie: config.NODE_ENV !== "development",
      }),
    );
  }

  const audit = new AuditEmitter(
    deps.auditPublisher ?? new LogAuditPublisher(logger),
    logger,
  );

  // Routes with no policy skip authn and are answered 404 by authz (default-deny).
  app.use(
    authn(deps.authProvider ?? buildAuthProvider(config), {
      requiresAuth: (req) => {
        const entry = resolveRoute(req.method, req.path);
        return entry !== undefined && entry.access.kind !== "PUBLIC";
      },
      onAuthFailure: (req, res, reasonCode) => {
        audit.authFailure(req, res, reasonCode);
      },
    }),
  );
  app.use(
    requestContext({
      resolver: new OrganizationContextResolver({
        client:
          deps.organizationServiceClient ??
          buildOrganizationClient(config, logger),
        cacheTtlSeconds: config.ORGANIZATION_CONTEXT_CACHE_TTL_SECONDS ?? 0,
      }),
      ...(deps.freshMembershipOnSensitive === true
        ? {
            fresh: (req: Request) =>
              resolveRoute(req.method, req.path)?.rateClass === "sensitive",
          }
        : {}),
    }),
  );
  app.use("/api/v1/me", meRoutes());
  app.use(
    authz({
      onAuthorized: (req, res, roles) => {
        audit.adminAction(req, res, roles);
      },
    }),
  );
  // Body step, after authz. R51: upload classes are streamed and byte-counted, never parsed.
  app.use((req, res, next) => {
    const entry = routeEntryOf(res);
    if (entry !== undefined && isStreamedBodyClass(entry.bodyClass)) {
      next();
      return;
    }
    jsonParser(req, res, next);
  });
  app.use(bodyLimit(resolveBodyLimits(config, defaultBodyBytes)));
  const downstreamRoutes = buildDownstreamRoutes(config);
  app.use(
    createDownstreamProxy({
      routes: [...downstreamRoutes.values()],
      routeFor: (res) => {
        const entry = routeEntryOf(res);
        return entry === undefined ? undefined : downstreamRoutes.get(entry);
      },
      logger,
      timeoutMs: config.UPSTREAM_TIMEOUT_MS,
      invalidResponseEnabled: config.UPSTREAM_INVALID_RESPONSE_ENABLED,
    }),
  );
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
