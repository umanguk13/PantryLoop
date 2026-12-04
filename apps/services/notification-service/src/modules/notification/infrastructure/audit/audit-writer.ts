// Transaction-bound audit writer (task 4.4, FR-060, FR-061). Each supported action has a
// fixed metadata allowlist; nothing outside it reaches the audit row or the outbox event.
// Metadata values are identifiers, enum codes, booleans and integers only — never free
// text, addresses or contact data (PRV-001).
import { AppError } from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import type {
  Channel,
  NotificationCategory,
} from "../../domain/notification-types.ts";
import type { NotificationTx } from "../prisma/client.ts";
import { currentCorrelationId, OutboxWriter } from "../outbox/outbox-writer.ts";

/** Every audited action and exactly the metadata its allowlist admits. */
export type AuditAction =
  | {
      readonly action: "PREFERENCE_CHANGED";
      readonly resource: "preference";
      readonly metadata: {
        readonly scope: "USER" | "ORGANIZATION";
        readonly organizationId?: string;
        readonly category: NotificationCategory;
        readonly channel: Channel;
        readonly enabled: boolean;
      };
    }
  | {
      readonly action: "TEMPLATE_CHANGED";
      readonly resource: "template";
      readonly metadata: {
        readonly notificationType: string;
        readonly locale: string;
        readonly version: number;
        readonly isActive: boolean;
      };
    }
  | {
      readonly action: "DEAD_LETTER_ROUTED";
      readonly resource: "event";
      readonly metadata: {
        readonly eventType: string;
        readonly eventId: string;
        readonly reason: "SCHEMA_INVALID" | "RETRY_EXHAUSTED";
      };
    }
  | {
      readonly action: "NOTIFICATION_ACCESS";
      readonly resource: "notification";
      readonly metadata: Record<string, never>;
    };

export interface AuditRecordInput {
  readonly actor: string;
  readonly outcome: "SUCCESS" | "DENIED";
  readonly entry: AuditAction;
}

export class AuditWriter {
  private readonly tx: NotificationTx;
  private readonly outbox: OutboxWriter;

  constructor(tx: NotificationTx) {
    this.tx = tx;
    this.outbox = new OutboxWriter(tx);
  }

  /**
   * Writes the audit row and its AuditEventRecorded outbox row in the surrounding
   * transaction. The outbox payload carries no metadata, only the fixed envelope
   * fields of the AuditEventRecorded schema (FR-061).
   */
  async record(input: AuditRecordInput): Promise<void> {
    const { actor, outcome, entry } = input;
    if (findPrivateData(entry.metadata).length > 0) {
      throw new AppError(
        500,
        "AUDIT_METADATA_INVALID",
        "Audit metadata failed the private-data guard.",
      );
    }
    const occurredAt = new Date();
    const correlationId = currentCorrelationId();
    await this.tx.auditEvent.create({
      data: {
        actor,
        action: entry.action,
        resource: entry.resource,
        outcome,
        occurredAt,
        correlationId,
        metadata: entry.metadata,
      },
    });
    await this.outbox.writeAuditEventRecorded({
      actor,
      action: entry.action,
      resource: entry.resource,
      outcome,
      occurredAt: occurredAt.toISOString(),
      correlationId,
    });
  }
}
