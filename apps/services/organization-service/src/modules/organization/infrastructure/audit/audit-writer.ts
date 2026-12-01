/**
 * Audit writer (FR-110, FR-111, FR-113, SEC-008, EVT-001).
 *
 * `record` appends one `audit_event` row in the caller's transaction and emits `AuditEventRecorded`
 * through the outbox writer of the same transaction. `metadata` is built from a per-action allowlist
 * of keys, so free text from a request cannot reach it. Allowed values are short scalars (string,
 * number, boolean, null); a string that looks like an e-mail address or phone number is dropped.
 * An action without an allowlist entry gets empty metadata.
 */
import { randomUUID } from "node:crypto";
import {
  generateCorrelationId,
  getCorrelationId,
  isValidCorrelationId,
} from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import type { Prisma } from "../../../../generated/prisma/client.ts";
import { buildAuditEventRecorded } from "../../../../messaging/events.ts";
import type {
  AuditRecordInput,
  AuditWriter,
  OutboxWriter,
  PrismaTransaction,
} from "../prisma/unit-of-work.ts";

const MAX_METADATA_STRING_LENGTH = 200;

/** Keys (identifiers, enum values, versions) that may appear in metadata of any action. */
const COMMON_KEYS = ["organizationId", "aggregateVersion"] as const;

/** Audit actions of FR-110 and FR-111 with the extra metadata keys each may carry. */
export const AUDIT_METADATA_ALLOWLIST: Readonly<
  Record<string, readonly string[]>
> = {
  "organization.register": ["organizationType"],
  "profile.change": ["profileVersion"],
  "private_contact.change": [],
  "location.change": ["locationId"],
  "storefront.grant": ["locationId", "policyVersion"],
  "storefront.revoke": ["locationId"],
  "service_area.change": ["serviceAreaId", "changeKind"],
  "capability.change": ["capabilityVersion"],
  "invitation.create": ["invitationId", "role"],
  "invitation.accept": ["invitationId", "role"],
  "invitation.revoke": ["invitationId"],
  "membership.role_change": ["targetUserId", "previousRole", "newRole"],
  "membership.remove": ["targetUserId", "role"],
  "document.upload": ["documentId", "verificationCaseId"],
  "document.access": ["documentId", "verificationCaseId"],
  "verification.decision": ["verificationCaseId", "decision"],
  "organization.suspend": ["previousStatus"],
  "organization.reactivate": ["restoredStatus"],
  "account.status_change": ["targetUserId", "previousStatus", "newStatus"],
  "private_contact.admin_read": ["verificationCaseId", "purposeCode"],
  "access.denied": ["denialReason"],
  // ADR-0002 owner-side read (FR-120). Identifiers only, never address or coordinates.
  "location.private_read": ["locationId", "purposeRef", "callerService"],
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
        metadata: Prisma.InputJsonValue;
      };
    }): Promise<unknown>;
  };
}

export interface AuditWriterOptions {
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly allowlist?: Readonly<Record<string, readonly string[]>>;
}

export class PrismaAuditWriter implements AuditWriter {
  private readonly db: AuditDb;
  private readonly outbox: OutboxWriter;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly allowlist: Readonly<Record<string, readonly string[]>>;

  public constructor(
    db: AuditDb,
    outbox: OutboxWriter,
    options: AuditWriterOptions = {},
  ) {
    this.db = db;
    this.outbox = outbox;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
    this.allowlist = options.allowlist ?? AUDIT_METADATA_ALLOWLIST;
  }

  public async record(input: AuditRecordInput): Promise<void> {
    const occurredAt = this.now();
    const correlationId =
      input.correlationId !== undefined &&
      isValidCorrelationId(input.correlationId)
        ? input.correlationId
        : (getCorrelationId() ?? generateCorrelationId());
    await this.db.auditEvent.create({
      data: {
        id: this.newId(),
        occurredAt,
        actor: input.actor,
        action: input.action,
        resource: input.resource,
        outcome: input.outcome,
        correlationId,
        metadata: buildAuditMetadata(
          input.action,
          input.metadata,
          this.allowlist,
        ),
      },
    });
    // The event mirrors the row without `metadata` (FR-113).
    await this.outbox.add(
      buildAuditEventRecorded(
        {
          eventId: this.newId(),
          occurredAt: occurredAt.toISOString(),
          correlationId,
          causationId: null,
        },
        {
          actor: input.actor,
          action: input.action,
          resource: input.resource,
          outcome: input.outcome,
          occurredAt: occurredAt.toISOString(),
          correlationId,
        },
      ),
    );
  }
}

/** Factory shaped for `UnitOfWorkFactories.createAuditWriter`. */
export function createAuditWriter(
  tx: PrismaTransaction,
  outbox: OutboxWriter,
  options?: AuditWriterOptions,
): AuditWriter {
  return new PrismaAuditWriter(tx.client, outbox, options);
}
