import { registerGracefulShutdown } from "@pantryloop/backend-common";
import { createApp } from "./app.ts";
import { buildImpactRuntime } from "./composition.ts";
import { loadServiceConfig } from "./config/config.ts";
import { buildDependencyChecks } from "./observability/dependency-checks.ts";
import { createObservability } from "./observability/observability.ts";

const config = loadServiceConfig();
const { logger, metrics } = createObservability(config);
const impact = buildImpactRuntime(config, logger);

const app = createApp({
  config,
  logger,
  metrics,
  ...(impact === undefined ? {} : { impact }),
  checks: buildDependencyChecks(config),
  // Read only after the server is listening, so the later declaration is safe.
  isShuttingDown: () => shutdown.isShuttingDown(),
});

const server = app.listen(config.PORT, () => {
  logger.info("Service listening", { port: config.PORT });
});
// The broker is optional for the HTTP API; the runtime reconnects in the background.
const messaging = impact?.messaging;
messaging?.start();
const shutdown = registerGracefulShutdown({
  server,
  logger,
  hooks: [
    ...(messaging === undefined
      ? []
      : [{ name: "impact-messaging", run: () => messaging.stop() }]),
    ...(impact === undefined
      ? []
      : [{ name: "impact-database", run: impact.close }]),
  ],
});
