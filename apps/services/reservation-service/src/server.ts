import { registerGracefulShutdown } from "@pantryloop/backend-common";
import { createApp } from "./app.ts";
import { createReservationServiceRuntime } from "./composition.ts";
import { loadServiceConfig } from "./config/config.ts";
import { buildDependencyChecks } from "./observability/dependency-checks.ts";
import { createObservability } from "./observability/observability.ts";

const config = loadServiceConfig();
const { logger, metrics } = createObservability(config);
const runtime = createReservationServiceRuntime(config, logger);

const app = createApp({
  config,
  logger,
  metrics,
  domainRouters: runtime.routers,
  checks: buildDependencyChecks(config, {
    expirySchedulerRunning: runtime.isExpirySchedulerRunning,
  }),
  // Read only after the server is listening, so the later declaration is safe.
  isShuttingDown: () => shutdown.isShuttingDown(),
});

const server = app.listen(config.PORT, () => {
  logger.info("Service listening", { port: config.PORT });
});
const shutdown = registerGracefulShutdown({
  server,
  logger,
  hooks: [{ name: "reservation runtime", run: () => runtime.stop() }],
});
runtime.start();
