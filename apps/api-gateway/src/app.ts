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
import { createDownstreamProxy } from "./middleware/downstream-proxy.ts";

export interface AppDependencies {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly checks: readonly DependencyCheck[];
  /** True once shutdown started, so /ready fails and the load balancer drains traffic. */
  readonly isShuttingDown: () => boolean;
  readonly checkTimeoutMs?: number;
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
  // Authentication and rate limiting mount before the proxy (PL-002).
  app.use(
    createDownstreamProxy({
      routes: [
        {
          prefix: "/api/v1/organizations",
          service: "organization-service",
          baseUrl: config.ORGANIZATION_SERVICE_URL,
        },
      ],
      logger,
      timeoutMs: config.UPSTREAM_TIMEOUT_MS,
    }),
  );
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
