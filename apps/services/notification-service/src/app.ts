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
import { policyFromConfig } from "./config/config.ts";
import type { MembershipSnapshotReader } from "./modules/notification/presentation/middleware/recipient-scope.middleware.ts";
import { recipientScopeMiddleware } from "./modules/notification/presentation/middleware/recipient-scope.middleware.ts";
import { createNotificationRouter } from "./modules/notification/presentation/routes/notifications.router.ts";
import { createPreferencesRouter } from "./modules/notification/presentation/routes/preferences.router.ts";
import type { UnitOfWork } from "./modules/notification/infrastructure/prisma/unit-of-work.ts";

export interface AppDependencies {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly checks: readonly DependencyCheck[];
  /** True once shutdown started, so /ready fails and the load balancer drains traffic. */
  readonly isShuttingDown: () => boolean;
  readonly checkTimeoutMs?: number;
  readonly notification?: {
    readonly auth: AuthProvider;
    readonly memberships: MembershipSnapshotReader;
    readonly uow: UnitOfWork;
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
  app.use(["/api/v1/activity", "/api/v1/notifications"], (_req, res, next) => {
    res.locals[ROUTE_TEMPLATE_LOCALS_KEY] = "/api/v1/notification-resource";
    next();
  });
  app.use("/api/v1/preferences", (_req, res, next) => {
    res.locals[ROUTE_TEMPLATE_LOCALS_KEY] = "/api/v1/preference-resource";
    next();
  });
  if (deps.notification) {
    const { auth, memberships, uow } = deps.notification;
    app.use(
      ["/api/v1/activity", "/api/v1/notifications", "/api/v1/preferences"],
      userTokenMiddleware(auth),
      recipientScopeMiddleware({
        memberships,
        auditDenied: (userId) =>
          uow.run(({ denialAudit }) => denialAudit.record(userId)),
      }),
    );
    app.use("/api/v1", createNotificationRouter({ uow, config }));
    app.use(
      "/api/v1",
      createPreferencesRouter({ uow, policy: policyFromConfig(config) }),
    );
  } else {
    app.use(
      ["/api/v1/activity", "/api/v1/notifications", "/api/v1/preferences"],
      (_req, _res, next) => {
        next(
          new AppError(
            503,
            "SERVICE_UNAVAILABLE",
            "Notification service is temporarily unavailable.",
          ),
        );
      },
    );
  }
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
