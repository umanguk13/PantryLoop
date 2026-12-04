import { randomUUID } from "node:crypto";
import type { EventEnvelope } from "@pantryloop/contracts";
import auditSchema from "@pantryloop/contracts/events/AuditEventRecorded.v1.schema.json" with { type: "json" };
import reservedSchema from "@pantryloop/contracts/events/DonationReserved.v1.schema.json" with { type: "json" };
import {
  createAuditWriter,
  type AuditEventBuilder,
} from "../../src/modules/reservation/infrastructure/audit/audit-writer.ts";
import {
  compilePayloadValidators,
  createOutboxWriter,
} from "../../src/modules/reservation/infrastructure/outbox/outbox-writer.ts";
import {
  asTransactionalClient,
  createPrismaClient,
  type ReservationTx,
} from "../../src/modules/reservation/infrastructure/prisma/client.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import {
  createReservationRepositories,
  type ReservationRepositories,
} from "../../src/modules/reservation/infrastructure/prisma/repositories.ts";
import { UnitOfWork } from "../../src/modules/reservation/infrastructure/prisma/unit-of-work.ts";
import { RT_URL } from "./db.ts";

// Shared wiring for the PL-007 task 4.8 integration tests: the real Prisma client (reservation_rt),
// the real repository factory, audit writer and outbox writer, in one unit of work.

export const validators = compilePayloadValidators({
  AuditEventRecorded: auditSchema,
  DonationReserved: reservedSchema,
});

export const buildAuditEvent: AuditEventBuilder = (ctx, payload) => ({
  eventId: ctx.eventId,
  eventType: "AuditEventRecorded",
  schemaVersion: 1,
  occurredAt: ctx.occurredAt,
  correlationId: ctx.correlationId,
  causationId: ctx.causationId,
  producer: "reservation-service",
  aggregateId: payload.resource,
  payload: { ...payload },
});

export function createPrisma(): PrismaClient {
  return createPrismaClient({ databaseUrl: RT_URL as string });
}

export function createUnitOfWork(
  prisma: PrismaClient,
): UnitOfWork<ReservationRepositories, ReservationTx> {
  return new UnitOfWork<ReservationRepositories, ReservationTx>({
    client: asTransactionalClient(prisma),
    factories: {
      repositories: createReservationRepositories,
      outbox: (tx) => createOutboxWriter(tx, { validators }),
      audit: (tx) =>
        createAuditWriter(tx, createOutboxWriter(tx, { validators }), {
          buildAuditEvent,
        }),
    },
  });
}

export function donationReservedEvent(
  reservationId: string,
  donationId: string,
  correlationId: string,
): EventEnvelope {
  return {
    eventId: randomUUID(),
    eventType: "DonationReserved",
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    correlationId,
    causationId: null,
    producer: "reservation-service",
    aggregateId: reservationId,
    payload: {
      reservationId,
      donationId,
      ngoOrganizationId: randomUUID(),
      fulfillmentMode: "NGO_SELF_PICKUP",
      aggregateVersion: 1,
      occurredAt: new Date().toISOString(),
    },
  };
}

export function donationEvent(
  eventType: string,
  donationId: string,
  aggregateVersion: number,
  eventId: string = randomUUID(),
): EventEnvelope {
  return {
    eventId,
    eventType,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    correlationId: randomUUID(),
    causationId: null,
    producer: "donation-service",
    aggregateId: donationId,
    payload: { aggregateVersion },
  };
}
