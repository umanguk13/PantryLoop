import {
  createLogger,
  createMetricsRegistry,
} from "@pantryloop/backend-common";
import type { Logger, MetricsRegistry } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";
import { ProjectionStalenessGauge } from "./projection-staleness.ts";

export interface Observability {
  readonly logger: Logger;
  /** The PL-000 registry, with the projection-staleness gauge (FR-008) appended to its output. */
  readonly metrics: MetricsRegistry;
  /** Written by the staleness sampler. Read only by `metrics.render()`. */
  readonly staleness: ProjectionStalenessGauge;
}

export function createObservability(config: ServiceConfig): Observability {
  const base = createMetricsRegistry(config.SERVICE_NAME);
  const staleness = new ProjectionStalenessGauge();
  const metrics: MetricsRegistry = {
    ...base,
    render: () => `${base.render()}${staleness.render().join("\n")}\n`,
  };
  return {
    logger: createLogger({
      service: config.SERVICE_NAME,
      level: config.LOG_LEVEL,
    }),
    metrics,
    staleness,
  };
}
