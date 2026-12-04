import {
  createLogger,
  createMetricsRegistry,
} from "@pantryloop/backend-common";
import type { Logger, MetricsRegistry } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";

export interface Observability {
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
}

export function createObservability(config: ServiceConfig): Observability {
  return {
    logger: createLogger({
      service: config.SERVICE_NAME,
      level: config.LOG_LEVEL,
    }),
    metrics: createMetricsRegistry(config.SERVICE_NAME),
  };
}
