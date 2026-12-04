import {
  correlationIdMiddleware,
  createHealthRouter,
  createMetricsRouter,
  errorHandler,
  metricsMiddleware,
  notFoundHandler,
  userTokenMiddleware,
  AppError,
  ROUTE_TEMPLATE_LOCALS_KEY,
} from "@pantryloop/backend-common";
import type {
  AuthProvider,
  DependencyCheck,
  Logger,
  MetricsRegistry,
} from "@pantryloop/backend-common";
import express from "express";
import type { Express } from "express";
import type { ServiceConfig } from "./config/config.ts";
import type { ImpactPolicyConfig } from "./modules/impact/infrastructure/policy/policy-config.ts";
import type { MembershipFactsReader } from "./modules/impact/infrastructure/organization/http-membership-facts-reader.ts";
import type { PrismaClient } from "./modules/impact/infrastructure/prisma/generated/client.ts";
import { roleScopeMiddleware } from "./modules/impact/presentation/role-scope.ts";
import { createAuditRouter } from "./modules/impact/presentation/routes/audit.router.ts";
import { createDashboardsRouter } from "./modules/impact/presentation/routes/dashboards.router.ts";
import { createImpactRouter } from "./modules/impact/presentation/routes/impact.router.ts";

export interface AppDependencies {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly checks: readonly DependencyCheck[];
  /** True once shutdown started, so /ready fails and the load balancer drains traffic. */
  readonly isShuttingDown: () => boolean;
  readonly checkTimeoutMs?: number;
  readonly impact?: {
    readonly auth: AuthProvider;
    readonly memberships: MembershipFactsReader;
    readonly client: PrismaClient;
    readonly policy: ImpactPolicyConfig;
  };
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
  app.use(["/api/v1/dashboards", "/api/v1/impact"], (_req, res, next) => {
    res.locals[ROUTE_TEMPLATE_LOCALS_KEY] = "/api/v1/impact-resource";
    next();
  });
  if (deps.impact) {
    const { auth, memberships, client, policy } = deps.impact;
    app.use(
      ["/api/v1/dashboards", "/api/v1/impact"],
      userTokenMiddleware(auth),
      roleScopeMiddleware({ memberships }),
    );
    app.use("/api/v1", createDashboardsRouter({ client, policy }));
    app.use("/api/v1", createImpactRouter({ client, policy }));
    app.use("/api/v1", createAuditRouter({ client, policy }));
  } else {
    app.use(["/api/v1/dashboards", "/api/v1/impact"], (_req, _res, next) => {
      next(
        new AppError(
          503,
          "SERVICE_UNAVAILABLE",
          "Impact service is temporarily unavailable.",
        ),
      );
    });
  }
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
