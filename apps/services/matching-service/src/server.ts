import { registerGracefulShutdown } from "@pantryloop/backend-common";
import { createApp } from "./app.ts";
import { createMatchingServiceRuntime } from "./composition.ts";
import { loadServiceConfig } from "./config/config.ts";
import { buildDependencyChecks } from "./observability/dependency-checks.ts";
import { createObservability } from "./observability/observability.ts";

const config = loadServiceConfig();
const { logger, metrics, staleness } = createObservability(config);
// Fails startup when the database URL is missing or is not the runtime role (DO-002). The message never
// carries the URL.
const runtime = createMatchingServiceRuntime(config, { logger, staleness });

const app = createApp({
  config,
  logger,
  metrics,
  checks: buildDependencyChecks(config),
  // Read only after the server is listening, so the later declaration is safe.
  isShuttingDown: () => shutdown.isShuttingDown(),
  matchingApi: runtime.routers,
});

const server = app.listen(config.PORT, () => {
  logger.info("Service listening", { port: config.PORT });
  runtime.start();
});

// The server stops accepting connections first, then the runtime drains the sampler, relay and consumers.
const shutdown = registerGracefulShutdown({
  server,
  logger,
  hooks: [{ name: "matching-runtime", run: () => runtime.stop() }],
});
