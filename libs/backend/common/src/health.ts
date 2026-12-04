import { Router } from "express";

export type DependencyStatus = "up" | "down";
export type ReadyStatus = "ok" | "degraded" | "fail";

export interface DependencyCheck {
  readonly name: string;
  /**
   * critical: when down, readiness fails (503). Non-critical: readiness
   * reports degraded and stays 200 (design.md: RabbitMQ and Redis degrade,
   * PostgreSQL fails).
   */
  readonly critical: boolean;
  /** Resolve true when healthy. Reject or resolve false when not. */
  readonly check: () => Promise<boolean>;
}

export interface HealthRouterOptions {
  readonly serviceName: string;
  readonly checks?: readonly DependencyCheck[];
  readonly checkTimeoutMs?: number;
  /** When it returns true, readiness fails so the load balancer drains traffic. */
  readonly isShuttingDown?: () => boolean;
}

export interface ReadyReport {
  readonly status: ReadyStatus;
  readonly service: string;
  readonly checks: Record<string, DependencyStatus>;
}

async function runCheck(
  check: DependencyCheck,
  timeoutMs: number,
): Promise<DependencyStatus> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    const healthy = await Promise.race([
      check.check().catch(() => false),
      timeout,
    ]);
    return healthy ? "up" : "down";
  } finally {
    clearTimeout(timer);
  }
}

export async function evaluateReadiness(
  options: HealthRouterOptions,
): Promise<ReadyReport> {
  const checks = options.checks ?? [];
  const timeoutMs = options.checkTimeoutMs ?? 2000;
  const results = await Promise.all(
    checks.map(async (c) => [c.name, await runCheck(c, timeoutMs)] as const),
  );
  const statuses: Record<string, DependencyStatus> = {};
  let status: ReadyStatus = "ok";
  for (const [name, result] of results) {
    statuses[name] = result;
    if (result === "down") {
      const critical = checks.find((c) => c.name === name)?.critical ?? true;
      if (critical) status = "fail";
      else if (status === "ok") status = "degraded";
    }
  }
  if (options.isShuttingDown?.() === true) status = "fail";
  return { status, service: options.serviceName, checks: statuses };
}

/**
 * GET /health: liveness, no dependency calls.
 * GET /ready: dependency state. 200 for ok or degraded, 503 for fail.
 * Responses expose dependency names and up/down only, never error text.
 */
export function createHealthRouter(options: HealthRouterOptions): Router {
  const router = Router();
  router.get("/health", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ status: "ok", service: options.serviceName });
  });
  router.get("/ready", async (_req, res, next) => {
    try {
      const report = await evaluateReadiness(options);
      res.setHeader("Cache-Control", "no-store");
      res.status(report.status === "fail" ? 503 : 200).json(report);
    } catch (error) {
      next(error);
    }
  });
  return router;
}
