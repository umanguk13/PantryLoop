import { registerGracefulShutdown } from "@pantryloop/backend-common";
import { buildAuthProvider, createApp } from "./app.ts";
import { createAuditPublisher } from "./audit/audit-publisher.ts";
import { collectConfigWarnings, loadServiceConfig } from "./config/config.ts";
import { buildDependencyChecks } from "./observability/dependency-checks.ts";
import { createObservability } from "./observability/observability.ts";

const config = loadServiceConfig();
const { logger, metrics } = createObservability(config);
for (const warning of collectConfigWarnings(config)) logger.warn(warning);

// One provider, so the app and the readiness check share the same JWKS cache.
const authProvider = buildAuthProvider(config);

// RabbitMQ publisher when RABBITMQ_URL is set, otherwise the log fallback (task 25.1).
const auditPublisher = createAuditPublisher(config.RABBITMQ_URL, logger);

const app = createApp({
  config,
  logger,
  metrics,
  authProvider,
  auditPublisher,
  checks: buildDependencyChecks(config, authProvider),
  // Read only after the server is listening, so the later declaration is safe.
  isShuttingDown: () => shutdown.isShuttingDown(),
});

const server = app.listen(config.PORT, () => {
  logger.info("Service listening", { port: config.PORT });
});
const shutdown = registerGracefulShutdown({ server, logger });
