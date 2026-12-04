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
 * Audit writer (FR-120, FR-121, FR-123). Appends to `audit_event` on the unit-of-work transaction and emits
 * `AuditEventRecorded` through the outbox writer on the same transaction. The runtime role has INSERT and
 * SELECT only on `audit_event`, and this class issues nothing else.
 *
 * `metadata` is built from a per-action allowlist of identifier and code fields. Anything else is dropped,
 * so a caller cannot put an address, contact, coordinate, instruction, URL or declaration text into the trail.
 */

const COMMON = [
  "donationId",
  "donorOrganizationId",
  "aggregateVersion",
] as const;

/** Allowed metadata keys per audit action. An action absent from this table cannot be written. */
export const AUDIT_METADATA_ALLOWLIST = {
  DONATION_CREATED: [...COMMON],
  DONATION_UPDATED: [...COMMON, "changedFieldCodes"],
  DONATION_LOCATION_WRITTEN: [...COMMON],
  PRIVATE_LOCATION_READ: [...COMMON, "purposeCode", "grantId"],
  /** Internal owner-side read for a purpose (FR-093). Carries the opaque purpose reference, never the address. */
  PRIVATE_LOCATION_READ_INTERNAL: [...COMMON, "purposeRef"],
  DONATION_IMAGE_UPLOADED: [...COMMON, "imageId"],
  DONATION_IMAGE_DELETED: [...COMMON, "imageId"],
  NON_PUBLISHED_ACCESS_REQUESTED: [...COMMON, "purposeCode"],
  DONATION_PUBLISHED: [...COMMON],
  DONATION_PAUSED: [...COMMON, "pauseKind", "holdKind"],
  DONATION_RESUMED: [...COMMON],
  DONATION_CANCELLED: [...COMMON, "reasonCode"],
  DONATION_EXPIRED: [...COMMON],
  HOLD_PLACED: [...COMMON, "holdKind", "holdId"],
  HOLD_RELEASED: [...COMMON, "holdKind", "holdId"],
  AVAILABILITY_CHANGED: [
    ...COMMON,
    "availabilityStatus",
    "reservationId",
    "reasonCode",
  ],
  ACCESS_DENIED: ["resourceType", "reasonCode", "requiredRoleCode"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export type AuditAction = keyof typeof AUDIT_METADATA_ALLOWLIST;

export const AUDIT_EVENT_RECORDED = "AuditEventRecorded";
export const AUDIT_EVENT_PRODUCER = "donation-service";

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
      .$queryRaw`INSERT INTO "donation"."audit_event" ("id", "occurred_at", "actor", "action", "resource", "outcome", "correlation_id", "metadata")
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
