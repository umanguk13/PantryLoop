import {
  JwksAuthProvider,
  tcpDependencyCheck,
} from "@pantryloop/backend-common";
import type { AuthProvider, DependencyCheck } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";

/**
 * JWKS readiness (R27). Passes while an unexpired cached key exists, because
 * verification keeps working then. Otherwise it probes the endpoint through a
 * forced refresh and passes only if that succeeds. Fails only when both are false.
 * Returns undefined when the provider is not JWKS-backed (auth not configured).
 */
export function jwksDependencyCheck(
  provider: AuthProvider,
): DependencyCheck | undefined {
  if (!(provider instanceof JwksAuthProvider)) return undefined;
  const cache = provider.keyCache;
  return {
    name: "jwks",
    critical: true,
    check: async (): Promise<boolean> => {
      if (cache.hasUnexpiredKey()) return true;
      try {
        await cache.refresh();
        return true;
      } catch {
        return cache.hasUnexpiredKey();
      }
    },
  };
}

/**
 * Organization Service readiness (R64). Critical, because the Gateway needs it for
 * live membership checks. TCP reachability only, no domain call. Left out when
 * ORGANIZATION_SERVICE_URL is not set. No other downstream service is probed.
 */
export function organizationServiceDependencyCheck(
  url: string | undefined,
): DependencyCheck | undefined {
  return tcpDependencyCheck({
    name: "organization-service",
    url,
    defaultPort: url?.startsWith("https:") === true ? 443 : 80,
    critical: true,
  });
}

/**
 * RabbitMQ readiness (R64, A44). Non-critical: a broker outage reports degraded in
 * /ready and never fails readiness, because audit publication is best-effort.
 * Left out when RABBITMQ_URL is not set.
 */
export function rabbitmqDependencyCheck(
  url: string | undefined,
): DependencyCheck | undefined {
  return tcpDependencyCheck({
    name: "rabbitmq",
    url,
    defaultPort: url?.startsWith("amqps:") === true ? 5671 : 5672,
    critical: false,
  });
}

/**
 * Dependencies reported by /ready. JWKS and Organization Service (critical) fail
 * readiness. Redis (rate limits) and RabbitMQ (audit) degrade readiness instead of
 * failing it. A dependency whose URL is not configured is left out.
 */
export function buildDependencyChecks(
  config: ServiceConfig,
  authProvider?: AuthProvider,
): DependencyCheck[] {
  return [
    authProvider === undefined ? undefined : jwksDependencyCheck(authProvider),
    organizationServiceDependencyCheck(config.ORGANIZATION_SERVICE_URL),
    tcpDependencyCheck({
      name: "redis",
      url: config.REDIS_URL,
      defaultPort: 6379,
      critical: false,
    }),
    rabbitmqDependencyCheck(config.RABBITMQ_URL),
  ].filter((check): check is DependencyCheck => check !== undefined);
}
