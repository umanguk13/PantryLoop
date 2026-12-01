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
import { buildOrganizationComposition } from "./composition.ts";
import type { OrganizationComposition } from "./composition.ts";
import type { ServiceConfig } from "./config/config.ts";

export interface AppDependencies {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly checks: readonly DependencyCheck[];
  /** True once shutdown started, so /ready fails and the load balancer drains traffic. */
  readonly isShuttingDown: () => boolean;
  readonly checkTimeoutMs?: number;
  /**
   * Routers and dependencies. server.ts builds it so it can close the database pool on shutdown.
   * When absent, createApp builds one from `config` (tests).
   */
  readonly organization?: OrganizationComposition;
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
  // Non-domain probe used to verify gateway routing and correlation ID propagation (task 10).
  app.get("/api/v1/organizations/ping", (_req, res) => {
    logger.info("Ping handled");
    res.json({ status: "ok", service: config.SERVICE_NAME });
  });
  // Public routers (/api/v1) first, the internal router (/internal/v1) last. Authentication runs
  // per route inside each router, so an unmatched path still reaches the not-found handler.
  const organization =
    deps.organization ?? buildOrganizationComposition(config, logger);
  for (const router of organization.routers) app.use(router);
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
