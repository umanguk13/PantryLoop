import { randomUUID } from "node:crypto";
import {
  generateCorrelationId,
  getCorrelationId,
  isValidCorrelationId,
} from "@pantryloop/backend-common";
import { buildFulfillmentEvent } from "../../../../messaging/events.ts";
import type { FulfillmentTx } from "../prisma/client.ts";
import type { AuditEntry } from "../prisma/unit-of-work.ts";
import { PrismaOutboxWriter } from "../outbox/outbox-writer.ts";

const purposes = new Set([
  "SELF_PICKUP_ADDRESS",
  "DELIVERY_PICKUP_ADDRESS",
  "DELIVERY_DROPOFF_ADDRESS",
]);
const denialCodes = new Set([
  "ACCESS_GRANT_INVALID",
  "FULFILLMENT_ON_HOLD",
  "FORBIDDEN",
  "NOT_FOUND",
  "UNAUTHORIZED",
  "UPSTREAM_UNAVAILABLE",
  "POLICY_NOT_CONFIGURED",
]);

function metadataFor(
  entry: AuditEntry,
): Record<string, string | number | null> {
  if (entry.action !== "fulfillment.disclosure" || !entry.metadata) return {};
  const { grantId, purpose, reasonCode, deniedAttemptCount } = entry.metadata;
  const result: Record<string, string | number | null> = {};
  if (
    grantId === null ||
    (typeof grantId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        grantId,
      ))
  ) {
    result["grantId"] = grantId;
  }
  if (typeof purpose === "string" && purposes.has(purpose))
    result["purpose"] = purpose;
  if (entry.outcome === "DENIED") {
    if (typeof reasonCode === "string" && denialCodes.has(reasonCode))
      result["reasonCode"] = reasonCode;
    if (
      typeof deniedAttemptCount === "number" &&
      Number.isSafeInteger(deniedAttemptCount) &&
      deniedAttemptCount > 0
    ) {
      result["deniedAttemptCount"] = deniedAttemptCount;
    }
  }
  return result;
}

export class PrismaAuditWriter {
  private readonly tx: FulfillmentTx;
  constructor(tx: FulfillmentTx) {
    this.tx = tx;
  }

  async record(entry: AuditEntry): Promise<void> {
    const now = new Date();
    const correlationId =
      entry.correlationId && isValidCorrelationId(entry.correlationId)
        ? entry.correlationId
        : (getCorrelationId() ?? generateCorrelationId());
    const id = randomUUID();
    const event = buildFulfillmentEvent(
      "AuditEventRecorded",
      id,
      {
        actor: entry.actor,
        action: entry.action,
        resource: entry.resource,
        outcome: entry.outcome,
        occurredAt: now.toISOString(),
        correlationId,
      },
      correlationId,
      null,
      now,
    );
    await this.tx.auditEvent.create({
      data: {
        id,
        occurredAt: now,
        actor: entry.actor,
        action: entry.action,
        resource: entry.resource,
        outcome: entry.outcome,
        correlationId,
        metadata: metadataFor(entry),
      },
    });
    await new PrismaOutboxWriter(this.tx).add(event);
  }
}
