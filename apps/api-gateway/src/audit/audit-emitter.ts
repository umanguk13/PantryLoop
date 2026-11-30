/**
 * Gateway audit emitter (PL-002 task 16.1; R28, R29, N3, S3).
 *
 * Builds `AuditEventRecorded` drafts for (a) 401 failures on sensitive routes and
 * (b) every request made by a PLATFORM_ADMIN, and hands them to an injected `AuditPublisher`.
 *
 * - Best effort: a publisher that throws or rejects never breaks the request.
 * - No storage here. The gateway owns no schema (OD-8). The RabbitMQ publisher is task 25.1.
 * - The audited actor comes only from the verified identity (`res.locals.identity`), never
 *   from a request header or body. Failed authentication has no verified actor, so it is null.
 * - Every payload passes through `redact` and carries no address, contact, token or query string.
 * - There is no impersonation: there is no field or code path for acting as another user.
 *
 * No `AuditEventRecorded` JSON schema exists in libs/contracts yet (task 25.1 is blocked on it),
 * and the event envelope `producer` enum does not list the gateway. So this module produces the
 * draft (type, aggregate, payload) and leaves envelope wrapping to the RabbitMQ publisher.
 */
import {
  correlationIdOf,
  identityOf,
  redact,
} from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import type { Request, Response } from "express";
import { resolveRoute } from "../authorization/route-registry.ts";
import { normalizedPathOf } from "../middleware/path-normalization.ts";
import { classifyRoute } from "../middleware/rate-limit.ts";

export const AUDIT_EVENT_TYPE = "AuditEventRecorded";
export const AUDIT_SCHEMA_VERSION = 1;
export const PLATFORM_ADMIN_ROLE = "PLATFORM_ADMIN";

export type AuditAction = "AUTH_FAILURE_SENSITIVE_ROUTE" | "ADMIN_ACTION";

export interface AuditPayload {
  readonly action: AuditAction;
  readonly outcome: "DENIED" | "ALLOWED";
  /** Verified token `sub`, or null when no identity was verified. */
  readonly actorUserId: string | null;
  readonly reasonCode?: string;
  readonly method: string;
  /** Route template (R63), for example `/api/v1/donations/{id}`. Never the query string or expanded parameters. */
  readonly path: string;
  readonly routeClass: "general" | "sensitive";
  readonly correlationId: string;
  readonly occurredAt: string;
}

export interface AuditEventDraft {
  readonly eventType: typeof AUDIT_EVENT_TYPE;
  readonly schemaVersion: typeof AUDIT_SCHEMA_VERSION;
  readonly aggregateId: string;
  readonly correlationId: string;
  readonly payload: AuditPayload;
}

/** Port. Implementations may be async. Failures are swallowed by the emitter. */
export interface AuditPublisher {
  publish(event: AuditEventDraft): void | Promise<void>;
}

/** Records drafts in memory. For tests. */
export class InMemoryAuditPublisher implements AuditPublisher {
  readonly events: AuditEventDraft[] = [];

  publish(event: AuditEventDraft): void {
    this.events.push(event);
  }
}

/** Fallback when RabbitMQ is not configured: writes the (redacted) draft to the structured log. */
export class LogAuditPublisher implements AuditPublisher {
  private readonly logger: Logger;

  constructor(logger: Logger) {
    this.logger = logger;
  }

  publish(event: AuditEventDraft): void {
    this.logger.info("audit.event", { audit: redact(event) as object });
  }
}

/** Discards events. */
export class NoopAuditPublisher implements AuditPublisher {
  publish(): void {
    // intentionally empty
  }
}

export class AuditEmitter {
  private readonly publisher: AuditPublisher;
  private readonly logger: Logger | undefined;
  private readonly now: () => Date;

  constructor(
    publisher: AuditPublisher,
    logger?: Logger,
    now: () => Date = () => new Date(),
  ) {
    this.publisher = publisher;
    this.logger = logger;
    this.now = now;
  }

  /** Call when authentication failed with 401 (UNAUTHENTICATED or TOKEN_EXPIRED). */
  authFailure(req: Request, res: Response, reasonCode: string): void {
    const routeClass = classifyRoute(req.path);
    if (routeClass !== "sensitive") return;
    this.emit(
      this.build(req, res, {
        action: "AUTH_FAILURE_SENSITIVE_ROUTE",
        outcome: "DENIED",
        reasonCode,
        routeClass,
      }),
    );
  }

  /** Call for an authorized request. Emits only when the verified caller holds PLATFORM_ADMIN. */
  adminAction(req: Request, res: Response, roles: readonly string[]): void {
    if (!roles.includes(PLATFORM_ADMIN_ROLE)) return;
    if (identityOf(res) === undefined) return;
    this.emit(
      this.build(req, res, {
        action: "ADMIN_ACTION",
        outcome: "ALLOWED",
        routeClass: classifyRoute(req.path),
      }),
    );
  }

  private build(
    req: Request,
    res: Response,
    fields: Pick<AuditPayload, "action" | "outcome" | "routeClass"> & {
      reasonCode?: string;
    },
  ): AuditEventDraft {
    const correlationId = correlationIdOf(res);
    const actorUserId = identityOf(res)?.userId ?? null;
    const raw: AuditPayload = {
      ...fields,
      actorUserId,
      method: req.method,
      // R63: the route template, never expanded path parameters.
      path:
        resolveRoute(req.method, normalizedPathOf(res) ?? req.path)?.pattern ??
        "UNMATCHED",
      correlationId,
      occurredAt: this.now().toISOString(),
    };
    // `redact` is the single gate for every payload value.
    const payload = redact(raw) as AuditPayload;
    return {
      eventType: AUDIT_EVENT_TYPE,
      schemaVersion: AUDIT_SCHEMA_VERSION,
      aggregateId: actorUserId ?? correlationId,
      correlationId,
      payload,
    };
  }

  private emit(event: AuditEventDraft): void {
    try {
      const result = this.publisher.publish(event);
      if (result instanceof Promise) {
        result.catch((error: unknown) => {
          this.warn(error);
        });
      }
    } catch (error) {
      this.warn(error);
    }
  }

  private warn(error: unknown): void {
    this.logger?.warn("audit.publish_failed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }
}
