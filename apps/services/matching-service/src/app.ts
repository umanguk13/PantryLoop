import {
  correlationIdMiddleware,
  createHealthRouter,
  createMetricsRouter,
  errorHandler,
  metricsMiddleware,
  notFoundHandler,
} from "@pantryloop/backend-common";
import type {
  DependencyCheck,
  Logger,
  MetricsRegistry,
} from "@pantryloop/backend-common";
import express from "express";
import type { Express } from "express";
import type { ServiceConfig } from "./config/config.ts";
import {
  MATCHING_ROUTE_PREFIXES,
  type MatchingRouters,
} from "./modules/matching/presentation/create-matching-routers.ts";

export interface AppDependencies {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly checks: readonly DependencyCheck[];
  /** True once shutdown started, so /ready fails and the load balancer drains traffic. */
  readonly isShuttingDown: () => boolean;
  readonly checkTimeoutMs?: number;
  /**
   * The public and internal routers (`createMatchingServiceRuntime(...).routers`). Optional so the PL-000
   * skeleton tests and the OpenAPI skeleton check can build the app without a database. When absent no
   * domain route is mounted.
   */
  readonly matchingApi?: MatchingRouters;
}

export function createApp(deps: AppDependencies): Express {
  const { config, logger, metrics } = deps;
  const app = express();
  app.disable("x-powered-by");
  app.use(correlationIdMiddleware());
  app.use(metricsMiddleware(metrics));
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
  // Domain routers. `/internal/v1` is never routed by the gateway. Each router authenticates and
  // authorizes its own requests, so the mount order only has to keep them ahead of the 404 handler.
  if (deps.matchingApi !== undefined) {
    const api = deps.matchingApi;
    app.use(MATCHING_ROUTE_PREFIXES.marketplace, api.marketplace);
    app.use(MATCHING_ROUTE_PREFIXES.matches, api.matches);
    app.use(MATCHING_ROUTE_PREFIXES.matchPolicies, api.matchPolicies);
    app.use(MATCHING_ROUTE_PREFIXES.internal, api.internal);
  }
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
