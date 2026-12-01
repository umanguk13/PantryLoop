import { tcpDependencyCheck } from "@pantryloop/backend-common";
import type { DependencyCheck } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";

/**
 * Dependencies reported by /ready. PostgreSQL fails readiness. RabbitMQ, Redis, Supabase Storage and the
 * Organization Service report degraded (design.md, failure behavior, FS-020, FS-021, FS-026): requests that
 * need them fail closed with a stable error, the service itself stays ready.
 * A dependency whose URL is not configured is left out. Real clients replace
 * these reachability probes when the database and broker are wired in.
 */
export function buildDependencyChecks(
  config: ServiceConfig,
): DependencyCheck[] {
  return [
    tcpDependencyCheck({
      name: "database",
      url: config.DONATION_DATABASE_URL,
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
    tcpDependencyCheck({
      name: "storage",
      url: config.SUPABASE_URL,
      defaultPort: 443,
      critical: false,
    }),
    tcpDependencyCheck({
      name: "organization-service",
      url: config.ORGANIZATION_SERVICE_URL,
      defaultPort: 80,
      critical: false,
    }),
  ].filter((check): check is DependencyCheck => check !== undefined);
}
