import { tcpDependencyCheck } from "@pantryloop/backend-common";
import type { DependencyCheck } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";

/**
 * Dependencies reported by /ready. Redis (rate limits) degrades readiness instead of failing it.
 * A dependency whose URL is not configured is left out. Real clients replace
 * these reachability probes when the database and broker are wired in.
 */
export function buildDependencyChecks(
  config: ServiceConfig,
): DependencyCheck[] {
  return [
    tcpDependencyCheck({
      name: "redis",
      url: config.REDIS_URL,
      defaultPort: 6379,
      critical: false,
    }),
  ].filter((check): check is DependencyCheck => check !== undefined);
}
