import { registerGracefulShutdown } from "@pantryloop/backend-common";
import { createApp } from "./app.ts";
import { buildNotificationRuntime } from "./composition.ts";
import { loadServiceConfig } from "./config/config.ts";
import { buildDependencyChecks } from "./observability/dependency-checks.ts";
import { createObservability } from "./observability/observability.ts";

const config = loadServiceConfig();
const { logger, metrics } = createObservability(config);
const notification = buildNotificationRuntime(config);

const app = createApp({
  config,
  logger,
  metrics,
  ...(notification === undefined ? {} : { notification }),
  checks: buildDependencyChecks(config),
  // Read only after the server is listening, so the later declaration is safe.
  isShuttingDown: () => shutdown.isShuttingDown(),
});

const server = app.listen(config.PORT, () => {
  logger.info("Service listening", { port: config.PORT });
});
const shutdown = registerGracefulShutdown({
  server,
  logger,
  hooks:
    notification === undefined
      ? []
      : [{ name: "notification-database", run: notification.close }],
});
