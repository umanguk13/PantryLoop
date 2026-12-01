import { tcpDependencyCheck } from "@pantryloop/backend-common";
import type { DependencyCheck } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";

/**
 * Dependencies reported by /ready. PostgreSQL fails readiness. RabbitMQ, Redis and Storage report degraded (design.md, failure behavior).
 * A dependency whose URL is not configured is left out. Real clients replace
 * these reachability probes when the database and broker are wired in.
 */
export function buildDependencyChecks(
  config: ServiceConfig,
): DependencyCheck[] {
  return [
    tcpDependencyCheck({
      name: "database",
      url: config.ORGANIZATION_DATABASE_URL,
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
    // Supabase Storage holds verification documents only. Down means degraded, never not-ready (FS-023, FS-027).
    tcpDependencyCheck({
      name: "storage",
      url: config.SUPABASE_URL,
      defaultPort: config.SUPABASE_URL?.startsWith("http:") === true ? 80 : 443,
      critical: false,
    }),
  ].filter((check): check is DependencyCheck => check !== undefined);
}
