/**
 * Audit writer (FR-009, FR-012, SEC-008, EVT-001).
 *
 * `record` appends one `audit_event` row in the caller's transaction and emits `AuditEventRecorded`
 * through the outbox writer of the same transaction. `metadata` is built from a per-action allowlist of
 * keys, so free text (reasons, appeal statements) from a request cannot reach it. Allowed values are short
 * scalars; a value the private-data guard flags is dropped. An action without an allowlist entry gets
 * empty metadata. The emitted event mirrors the row without `metadata`.
 *
 * The envelope builder is injected (the typed builder lives in `src/messaging/events.ts`).
 */
import { randomUUID } from "node:crypto";
import {
  generateCorrelationId,
  getCorrelationId,
  isValidCorrelationId,
} from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import type { ReservationTx } from "../prisma/client.ts";
import type {
  AuditEntry,
  AuditWriterPort,
  OutboxWriterPort,
} from "../prisma/unit-of-work.ts";

const MAX_METADATA_STRING_LENGTH = 200;

/** Identifier and version keys that may appear in the metadata of any action. */
const COMMON_KEYS = [
  "reservationId",
  "donationId",
  "aggregateVersion",
] as const;

/** Reservation audit actions with the extra metadata keys each may carry. Never free text or contact data. */
export const AUDIT_METADATA_ALLOWLIST: Readonly<
  Record<string, readonly string[]>
> = {
  "reservation.create": ["fulfillmentMode", "ngoOrganizationId"],
  "reservation.accept": ["fromStatus", "toStatus"],
  "reservation.donor_approval": ["consentPolicyVersion"],
  "reservation.cancel": ["fromStatus", "toStatus", "cancelledBy"],
  "reservation.expire": ["fromStatus", "toStatus"],
  "reservation.reject": ["fromStatus", "toStatus"],
  "reservation.no_show": ["fromStatus", "toStatus"],
  "reservation.appeal": ["appealStatus"],
  "reservation.appeal_resolve": ["appealStatus"],
  "access.denied": ["denialReason"],
};

type MetadataScalar = string | number | boolean | null;

function isAllowedScalar(value: unknown): value is MetadataScalar {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  return (
    typeof value === "string" && value.length <= MAX_METADATA_STRING_LENGTH
  );
}

/** Keeps only allowlisted keys with short scalar values that carry no private data. */
export function buildAuditMetadata(
  action: string,
  metadata: Readonly<Record<string, unknown>> | undefined,
  allowlist: Readonly<
    Record<string, readonly string[]>
  > = AUDIT_METADATA_ALLOWLIST,
): Record<string, MetadataScalar> {
  const extra = allowlist[action];
  if (extra === undefined || metadata === undefined) return {};
  const allowed = new Set<string>([...COMMON_KEYS, ...extra]);
  const out: Record<string, MetadataScalar> = {};
  for (const key of allowed) {
    if (!Object.hasOwn(metadata, key)) continue;
    const value = metadata[key];
    if (!isAllowedScalar(value)) continue;
    if (findPrivateData({ [key]: value }).length > 0) continue;
    out[key] = value;
  }
  return out;
}

/** Insert surface of the `audit_event` table used by the writer. */
export interface AuditDb {
  readonly auditEvent: {
    create(args: {
      data: {
        id: string;
        occurredAt: Date;
        actor: string;
        action: string;
        resource: string;
        outcome: string;
        correlationId: string;
        metadata: object;
      };
    }): Promise<unknown>;
  };
}

/** Context passed to the event builder. */
export interface AuditEventContext {
  readonly eventId: string;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly causationId: string | null;
}

/** Payload of `AuditEventRecorded`: the row without `metadata` (no private data). */
export interface AuditEventRecordedPayload {
  readonly actor: string;
  readonly action: string;
  readonly resource: string;
  readonly outcome: string;
  readonly occurredAt: string;
  readonly correlationId: string;
}

export type AuditEventBuilder = (
  ctx: AuditEventContext,
  payload: AuditEventRecordedPayload,
) => EventEnvelope;

export interface AuditWriterOptions {
  readonly buildAuditEvent: AuditEventBuilder;
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly allowlist?: Readonly<Record<string, readonly string[]>>;
}

export class PrismaAuditWriter implements AuditWriterPort {
  private readonly db: AuditDb;
  private readonly outbox: OutboxWriterPort;
  private readonly buildAuditEvent: AuditEventBuilder;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly allowlist: Readonly<Record<string, readonly string[]>>;

  constructor(
    db: AuditDb,
    outbox: OutboxWriterPort,
    options: AuditWriterOptions,
  ) {
    this.db = db;
    this.outbox = outbox;
    this.buildAuditEvent = options.buildAuditEvent;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
    this.allowlist = options.allowlist ?? AUDIT_METADATA_ALLOWLIST;
  }

  async record(entry: AuditEntry): Promise<void> {
    const occurredAt = this.now();
    const correlationId =
      entry.correlationId !== undefined &&
      isValidCorrelationId(entry.correlationId)
        ? entry.correlationId
        : (getCorrelationId() ?? generateCorrelationId());
    await this.db.auditEvent.create({
      data: {
        id: this.newId(),
        occurredAt,
        actor: entry.actor,
        action: entry.action,
        resource: entry.resource,
        outcome: entry.outcome,
        correlationId,
        metadata: buildAuditMetadata(
          entry.action,
          entry.metadata,
          this.allowlist,
        ),
      },
    });
    await this.outbox.add(
      this.buildAuditEvent(
        {
          eventId: this.newId(),
          occurredAt: occurredAt.toISOString(),
          correlationId,
          causationId: null,
        },
        {
          actor: entry.actor,
          action: entry.action,
          resource: entry.resource,
          outcome: entry.outcome,
          occurredAt: occurredAt.toISOString(),
          correlationId,
        },
      ),
    );
  }
}

/** Factory shaped for `UnitOfWorkFactories.audit`. */
export function createAuditWriter(
  tx: ReservationTx,
  outbox: OutboxWriterPort,
  options: AuditWriterOptions,
): AuditWriterPort {
  return new PrismaAuditWriter(tx, outbox, options);
}
