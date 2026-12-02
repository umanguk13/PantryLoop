import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  asTransactionalClient,
  createPrismaClient,
} from "../../src/modules/fulfillment/infrastructure/prisma/client.ts";
import { UnitOfWork } from "../../src/modules/fulfillment/infrastructure/prisma/unit-of-work.ts";
import { runtimeUrl, skipDatabase } from "./db.ts";

test(
  "Prisma unit of work rolls back aggregate, history, audit and outbox together",
  { skip: skipDatabase },
  async () => {
    assert.ok(runtimeUrl);
    const prisma = createPrismaClient({ databaseUrl: runtimeUrl });
    const id = randomUUID();
    const eventId = randomUUID();
    const failure = new Error("synthetic rollback");
    const unit = new UnitOfWork({
      client: asTransactionalClient(prisma),
      logger: { warn: () => undefined },
      factories: {
        repositories: (tx) => ({
          fulfillment: tx.fulfillment,
          history: tx.fulfillmentStatusHistory,
        }),
        audit: (tx) => ({
          async record(entry) {
            await tx.auditEvent.create({
              data: {
                actor: entry.actor,
                action: entry.action,
                resource: entry.resource,
                outcome: entry.outcome,
              },
            });
          },
        }),
        outbox: (tx) => ({
          async add(event) {
            await tx.outbox.create({
              data: {
                eventId: event.eventId,
                eventType: event.eventType,
                payload: JSON.stringify(event),
              },
            });
          },
        }),
      },
    });
    try {
      await assert.rejects(
        unit.run(async ({ repositories, audit, outbox }) => {
          await repositories.fulfillment.create({
            data: {
              id,
              reservationId: randomUUID(),
              donationId: randomUUID(),
              ngoOrganizationId: randomUUID(),
              donorOrganizationId: randomUUID(),
              fulfillmentMode: "NGO_SELF_PICKUP",
              status: "CREATED",
              reservedQuantity: "10.000",
              unitCode: "kg",
            },
          });
          await repositories.history.create({
            data: { fulfillmentId: id, toStatus: "CREATED", actor: "system" },
          });
          await audit.record({
            actor: "system",
            action: "fulfillment.create",
            resource: id,
            outcome: "SUCCESS",
          });
          await outbox.add({
            eventId,
            aggregateId: id,
            eventType: "SyntheticTest",
            occurredAt: new Date().toISOString(),
            schemaVersion: 1,
            producer: "fulfillment-service",
            correlationId: "test-rollback",
            causationId: null,
            payload: { fulfillmentId: id },
          });
          throw failure;
        }),
        (error: unknown) => error === failure,
      );
      assert.equal(await prisma.fulfillment.count({ where: { id } }), 0);
      assert.equal(
        await prisma.fulfillmentStatusHistory.count({
          where: { fulfillmentId: id },
        }),
        0,
      );
      assert.equal(
        await prisma.auditEvent.count({ where: { resource: id } }),
        0,
      );
      assert.equal(await prisma.outbox.count({ where: { eventId } }), 0);
    } finally {
      await prisma.$disconnect();
    }
  },
);
