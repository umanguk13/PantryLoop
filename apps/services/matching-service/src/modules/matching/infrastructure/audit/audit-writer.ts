import { randomUUID } from "node:crypto";
import {
  generateCorrelationId,
  getCorrelationId,
  isValidCorrelationId,
} from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import type {
  AuditEntry,
  AuditWriterPort,
  OutboxWriterPort,
  SqlTransaction,
} from "../prisma/unit-of-work.ts";

/**
 * Audit writer (EVT-004, EVT-006, PRV-003). Appends to `audit_event` on the unit-of-work transaction and
 * emits `AuditEventRecorded` through the outbox writer on the same transaction. The runtime role has INSERT
 * and SELECT only on `audit_event` (SEC-007), and this class issues nothing else.
 *
 * `metadata` is built from a per-action allowlist of identifier and code fields. Anything else is dropped,
 * so a caller cannot put an address, contact, coordinate, URL or free text into the trail. This service
 * stores no private data, and the guard is a second line of defense.
 */

/** Allowed metadata keys per audit action. An action absent from this table cannot be written. */
export const AUDIT_METADATA_ALLOWLIST = {
  /** A Platform_Admin created a policy version (FR-050). */
  POLICY_VERSION_CREATED: ["policyVersionId"],
  /** A Platform_Admin activated a policy version (FR-052). */
  POLICY_VERSION_ACTIVATED: ["policyVersionId", "previousPolicyVersionId"],
  /** A projection rebuild was requested or finished (FR-007). */
  PROJECTION_REBUILD_REQUESTED: ["projectionKind"],
  PROJECTION_REBUILD_COMPLETED: ["projectionKind", "rowCount"],
  /** A consumed event was applied or discarded as stale (FR-003, FR-004). Carries the event correlation ID. */
  PROJECTION_EVENT_APPLIED: [
    "eventId",
    "eventType",
    "projectionKind",
    "donationId",
    "organizationId",
    "aggregateVersion",
  ],
  /** A relevant failed authorization (security.md, Audit). */
  ACCESS_DENIED: ["resourceType", "reasonCode", "requiredRoleCode"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export type AuditAction = keyof typeof AUDIT_METADATA_ALLOWLIST;

export const AUDIT_EVENT_RECORDED = "AuditEventRecorded";
export const AUDIT_EVENT_PRODUCER = "matching-service";

export class UnknownAuditActionError extends Error {
  constructor(action: string) {
    super(`Audit action is not allowlisted: ${action}`);
    this.name = "UnknownAuditActionError";
  }
}

function isAuditAction(action: string): action is AuditAction {
  return Object.hasOwn(AUDIT_METADATA_ALLOWLIST, action);
}

function isScalar(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isAllowedValue(value: unknown): boolean {
  return isScalar(value) || (Array.isArray(value) && value.every(isScalar));
}

/** Keeps only allowlisted keys with scalar (or scalar-array) values that pass the private-data guard. */
export function buildAuditMetadata(
  action: string,
  metadata: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  if (!isAuditAction(action)) throw new UnknownAuditActionError(action);
  const allowed: readonly string[] = AUDIT_METADATA_ALLOWLIST[action];
  const result: Record<string, unknown> = {};
  if (metadata === undefined) return result;
  for (const key of allowed) {
    if (!Object.hasOwn(metadata, key)) continue;
    const value = metadata[key];
    if (value === undefined || !isAllowedValue(value)) continue;
    if (findPrivateData({ [key]: value }).length > 0) continue;
    result[key] = value;
  }
  return result;
}

export interface AuditWriterOptions {
  /** Correlation ID used when the entry carries none. Defaults to the request async context, then a new ID. */
  readonly correlationId?: () => string | undefined;
  /** Injected for tests. */
  readonly now?: () => Date;
  /** Injected for tests. */
  readonly newId?: () => string;
}

export class AuditWriter implements AuditWriterPort {
  private readonly tx: SqlTransaction;
  private readonly outbox: OutboxWriterPort;
  private readonly fallbackCorrelationId: () => string | undefined;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(
    tx: SqlTransaction,
    outbox: OutboxWriterPort,
    options: AuditWriterOptions = {},
  ) {
    this.tx = tx;
    this.outbox = outbox;
    this.fallbackCorrelationId = options.correlationId ?? getCorrelationId;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
  }

  async record(entry: AuditEntry): Promise<void> {
    const metadata = buildAuditMetadata(entry.action, entry.metadata);
    const correlationId = this.resolveCorrelationId(entry.correlationId);
    const auditId = this.newId();
    const occurredAt = this.now().toISOString();
    await this.tx
      .$queryRaw`INSERT INTO "matching"."audit_event" ("id", "occurred_at", "actor", "action", "resource", "outcome", "correlation_id", "metadata")
      VALUES (${auditId}::uuid, ${occurredAt}::timestamptz, ${entry.actor}, ${entry.action}, ${entry.resource}, ${entry.outcome}, ${correlationId}, ${JSON.stringify(metadata)}::jsonb)
      RETURNING "id"::text AS "id"`;
    // The payload mirrors the audit row without metadata (design: event payloads).
    await this.outbox.add({
      eventId: this.newId(),
      eventType: AUDIT_EVENT_RECORDED,
      schemaVersion: 1,
      occurredAt,
      correlationId,
      causationId: null,
      producer: AUDIT_EVENT_PRODUCER,
      aggregateId: auditId,
      payload: {
        actor: entry.actor,
        action: entry.action,
        resource: entry.resource,
        outcome: entry.outcome,
        occurredAt,
        correlationId,
      },
    });
  }

  private resolveCorrelationId(explicit: string | undefined): string {
    if (isValidCorrelationId(explicit)) return explicit;
    const fallback = this.fallbackCorrelationId();
    return isValidCorrelationId(fallback) ? fallback : generateCorrelationId();
  }
}
