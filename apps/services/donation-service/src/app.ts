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
  createDonationsRouter,
  type DonationsRouterDeps,
} from "./modules/donation/presentation/routers/donations.router.ts";
import {
  createInternalRouter,
  type InternalRouterDeps,
} from "./modules/donation/presentation/routers/internal.router.ts";

export interface AppDependencies {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly checks: readonly DependencyCheck[];
  /** True once shutdown started, so /ready fails and the load balancer drains traffic. */
  readonly isShuttingDown: () => boolean;
  readonly checkTimeoutMs?: number;
  /**
   * Dependencies of the public router (`/api/v1/donations`). Optional so the PL-000 skeleton tests can build
   * the app without a database. When absent the route is not mounted.
   */
  readonly publicApi?: DonationsRouterDeps;
  /** Dependencies of the internal router (`/internal/v1`), never routed by the gateway. Same rule as `publicApi`. */
  readonly internalApi?: InternalRouterDeps;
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
  // Domain routers. The private-location internal router is not mounted until ADR-0002 (OD-14) is Accepted.
  if (deps.publicApi !== undefined) {
    app.use("/api/v1/donations", createDonationsRouter(deps.publicApi));
  }
  if (deps.internalApi !== undefined) {
    app.use("/internal/v1", createInternalRouter(deps.internalApi));
  }
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
