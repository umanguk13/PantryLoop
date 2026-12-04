// Transactional outbox writer for AuditEventRecorded (task 13.1, EVT-003, EVT-004).
// Validates the payload against its registered JSON Schema before insert.
import { randomUUID } from "node:crypto";
import {
  AppError,
  assertValidEvent,
  CORRELATION_ID_AMQP_HEADER,
  generateCorrelationId,
  getCorrelationId,
  isValidCorrelationId,
} from "@pantryloop/backend-common";
import { validateEventPayload } from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import type { ImpactTx } from "../prisma/client.ts";

export interface AuditEventRecordedPayload {
  readonly actor: string;
  readonly action: string;
  readonly resource: string;
  readonly outcome: string;
  readonly occurredAt: string;
  readonly correlationId: string;
}

/** The correlation ID of the active request/event, or a fresh one otherwise. */
export function currentCorrelationId(fallback?: string): string {
  const current = getCorrelationId();
  if (isValidCorrelationId(current)) return current;
  if (fallback !== undefined && isValidCorrelationId(fallback)) return fallback;
  return generateCorrelationId();
}

export class OutboxWriter {
  private readonly tx: ImpactTx;

  constructor(tx: ImpactTx) {
    this.tx = tx;
  }

  async writeAuditEventRecorded(
    input: AuditEventRecordedPayload,
  ): Promise<void> {
    const payload: Record<string, string> = { ...input };
    const event: EventEnvelope = {
      eventId: randomUUID(),
      eventType: "AuditEventRecorded",
      schemaVersion: 1,
      occurredAt: input.occurredAt,
      correlationId: input.correlationId,
      causationId: null,
      producer: "impact-service",
      aggregateId: input.resource,
      payload,
    };
    assertValidEvent(event);
    if (
      !validateEventPayload(event.eventType, event.schemaVersion, payload).valid
    ) {
      throw new AppError(
        500,
        "EVENT_PAYLOAD_INVALID",
        "The event payload is invalid.",
      );
    }
    await this.tx.outbox.create({
      data: {
        eventId: event.eventId,
        eventType: event.eventType,
        payload: { ...event, payload },
        headers: { [CORRELATION_ID_AMQP_HEADER]: input.correlationId },
      },
    });
  }
}
