import { randomUUID } from "node:crypto";
import { AppError, assertValidEvent } from "@pantryloop/backend-common";
import { validateEventPayload } from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";

const FIELDS = {
  DeliveryTaskCreated: [
    "fulfillmentId",
    "taskId",
    "donationId",
    "aggregateVersion",
    "occurredAt",
  ],
  DeliveryTaskAssigned: [
    "taskId",
    "fulfillmentId",
    "partnerOrgId",
    "operatorUserId",
    "assignmentMode",
    "aggregateVersion",
  ],
  DeliveryTaskReassigned: [
    "taskId",
    "fulfillmentId",
    "previousOperatorUserId",
    "newOperatorUserId",
    "reasonCode",
    "aggregateVersion",
  ],
  FulfillmentPickedUp: [
    "fulfillmentId",
    "custodyKind",
    "quantity",
    "unitCode",
    "aggregateVersion",
  ],
  FulfillmentDelivered: [
    "fulfillmentId",
    "quantity",
    "unitCode",
    "aggregateVersion",
  ],
  RecipientReceiptConfirmed: [
    "fulfillmentId",
    "reservationId",
    "recipientReceivedQuantity",
    "unitCode",
    "aggregateVersion",
  ],
  DonationCompleted: [
    "completionId",
    "fulfillmentId",
    "donationId",
    "reservationId",
    "verifiedQuantity",
    "unitCode",
    "aggregateVersion",
  ],
  QuantityDiscrepancyReported: [
    "fulfillmentId",
    "stage",
    "previousQuantity",
    "declaredQuantity",
    "unitCode",
    "aggregateVersion",
  ],
  VerifiedQuantityCorrected: [
    "fulfillmentId",
    "beforeValue",
    "afterValue",
    "unitCode",
    "aggregateVersion",
  ],
  IncidentOpened: ["fulfillmentId", "incidentId", "type", "aggregateVersion"],
  IncidentResolved: [
    "fulfillmentId",
    "incidentId",
    "outcome",
    "aggregateVersion",
  ],
  PickupDetailsRevoked: [
    "grantId",
    "fulfillmentId",
    "purpose",
    "reasonCode",
    "aggregateVersion",
  ],
  AuditEventRecorded: [
    "actor",
    "action",
    "resource",
    "outcome",
    "occurredAt",
    "correlationId",
  ],
} as const;

export type FulfillmentEventType = keyof typeof FIELDS;

export function assertFulfillmentEvent(event: EventEnvelope): void {
  assertValidEvent(event);
  if (!Object.hasOwn(FIELDS, event.eventType) || event.schemaVersion !== 1) {
    throw new AppError(
      500,
      "EVENT_PAYLOAD_INVALID",
      "Unsupported event type or version.",
    );
  }
  const validation = validateEventPayload(
    event.eventType,
    event.schemaVersion,
    event.payload,
  );
  if (!validation.valid) {
    throw new AppError(500, "EVENT_PAYLOAD_INVALID", "Invalid event payload.", {
      issues: validation.errors,
    });
  }
}

export function buildFulfillmentEvent(
  type: FulfillmentEventType,
  aggregateId: string,
  payload: Readonly<Record<string, unknown>>,
  correlationId: string,
  causationId: string | null = null,
  now: Date = new Date(),
): EventEnvelope {
  if (!Object.hasOwn(FIELDS, type))
    throw new AppError(500, "EVENT_PAYLOAD_INVALID", "Unsupported event type.");
  const validation = validateEventPayload(type, 1, payload);
  if (!validation.valid)
    throw new AppError(500, "EVENT_PAYLOAD_INVALID", "Invalid event payload.", {
      issues: validation.errors,
    });
  const fields: readonly string[] = FIELDS[type];
  const selected: Record<string, unknown> = {};
  for (const field of fields) selected[field] = payload[field];
  const event: EventEnvelope = {
    eventId: randomUUID(),
    eventType: type,
    schemaVersion: 1,
    occurredAt: now.toISOString(),
    correlationId,
    causationId,
    producer: "fulfillment-service",
    aggregateId,
    payload: selected,
  };
  assertFulfillmentEvent(event);
  return event;
}
