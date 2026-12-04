import { tcpDependencyCheck } from "@pantryloop/backend-common";
import type { DependencyCheck } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";

export const EXPIRY_SCHEDULER_CHECK = "expiry-scheduler";

export interface DependencyCheckOptions {
  /**
   * Reports whether the expiry poller is running. Used only when the poll interval is configured;
   * without it the check is left out, like an unconfigured URL.
   */
  readonly expirySchedulerRunning?: () => boolean;
}

/**
 * Dependencies reported by /ready. PostgreSQL fails readiness. RabbitMQ and Redis report degraded (design.md, failure behavior).
 * The expiry scheduler is an optional dependency: when `RESERVATION_EXPIRY_POLL_INTERVAL_MS` is unset it does not
 * run and /ready reports it as degraded (FR-051).
 * A dependency whose URL is not configured is left out. Real clients replace
 * these reachability probes when the database and broker are wired in.
 */
export function buildDependencyChecks(
  config: ServiceConfig,
  options: DependencyCheckOptions = {},
): DependencyCheck[] {
  const checks: (DependencyCheck | undefined)[] = [
    tcpDependencyCheck({
      name: "database",
      url: config.RESERVATION_DATABASE_URL,
      defaultPort: 5432,
      critical: true,
    }),
    tcpDependencyCheck({
      name: "rabbitmq",
      url: config.RABBITMQ_URL,
      defaultPort: 5672,
      critical: false,
    }),
    tcpDependencyCheck({
      name: "redis",
      url: config.REDIS_URL,
      defaultPort: 6379,
      critical: false,
    }),
    expirySchedulerCheck(config, options),
  ];
  return checks.filter(
    (check): check is DependencyCheck => check !== undefined,
  );
}

function expirySchedulerCheck(
  config: ServiceConfig,
  options: DependencyCheckOptions,
): DependencyCheck | undefined {
  if (config.RESERVATION_EXPIRY_POLL_INTERVAL_MS === undefined) {
    return {
      name: EXPIRY_SCHEDULER_CHECK,
      critical: false,
      check: () => Promise.resolve(false),
    };
  }
  const running = options.expirySchedulerRunning;
  if (running === undefined) return undefined;
  return {
    name: EXPIRY_SCHEDULER_CHECK,
    critical: false,
    check: () => Promise.resolve(running()),
  };
}
