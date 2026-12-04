// Transaction-bound audit writer (task 13.1, FR-060, FR-061). One helper used by every
// call site; each action has a fixed metadata allowlist of identifiers and codes only —
// never an address, contact detail or free text (PRV-001).
import { AppError } from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import type { ImpactTx } from "../prisma/client.ts";
import { currentCorrelationId, OutboxWriter } from "../outbox/outbox-writer.ts";

export type ImpactAuditEntry =
  | {
      readonly action: "DISCREPANCY_ADJUSTMENT";
      readonly resource: "donation-impact";
      readonly metadata: {
        readonly donationId: string;
        readonly reasonCode: string;
        readonly sourceEventId: string;
      };
    }
  | {
      readonly action: "UNRECONCILED_COMPLETION";
      readonly resource: "donation-impact";
      readonly metadata: {
        readonly donationId: string;
        readonly sourceEventId: string;
      };
    }
  | {
      readonly action: "CROSS_ORG_REPORT_READ";
      readonly resource: "impact-report";
      readonly metadata: { readonly route: string };
    };

export async function writeAuditEvent(
  tx: ImpactTx,
  input: {
    readonly actor: string;
    readonly outcome: "SUCCESS" | "DENIED";
    readonly entry: ImpactAuditEntry;
    readonly correlationId?: string | undefined;
  },
): Promise<void> {
  const { actor, outcome, entry } = input;
  if (findPrivateData(entry.metadata).length > 0) {
    throw new AppError(
      500,
      "AUDIT_METADATA_INVALID",
      "Audit metadata failed the private-data guard.",
    );
  }
  const occurredAt = new Date();
  const correlationId = currentCorrelationId(input.correlationId);
  await tx.auditEvent.create({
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
  await new OutboxWriter(tx).writeAuditEventRecorded({
    actor,
    action: entry.action,
    resource: entry.resource,
    outcome,
    occurredAt: occurredAt.toISOString(),
    correlationId,
  });
}
