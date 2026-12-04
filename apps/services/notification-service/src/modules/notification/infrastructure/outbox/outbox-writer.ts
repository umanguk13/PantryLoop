// Transactional outbox writer for AuditEventRecorded (task 4.4, FR-061). Validates the
// payload against its registered JSON Schema before insert and stamps the correlation ID.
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
import type { NotificationTx } from "../prisma/client.ts";

export interface AuditEventRecordedPayload {
  readonly actor: string;
  readonly action: string;
  readonly resource: string;
  readonly outcome: string;
  readonly occurredAt: string;
  readonly correlationId: string;
}

/** The correlation ID of the active request, or a fresh one outside a request. */
export function currentCorrelationId(): string {
  const current = getCorrelationId();
  return isValidCorrelationId(current) ? current : generateCorrelationId();
}

export class OutboxWriter {
  private readonly tx: NotificationTx;

  constructor(tx: NotificationTx) {
    this.tx = tx;
  }

  /** Inserts one AuditEventRecorded outbox row in the surrounding transaction. */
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
      producer: "notification-service",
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
