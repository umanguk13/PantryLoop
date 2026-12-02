import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import fc from "fast-check";
import { AppError } from "@pantryloop/backend-common";
import { fixture } from "../support/fixture.ts";
import {
  expectSqlState,
  runtimeUrl,
  skipDatabase,
  withTransaction,
  insertFulfillment,
} from "./db.ts";
import { consumeFulfillmentEvent } from "../../src/modules/fulfillment/application/consume-events.ts";
import { readFulfillment } from "../../src/modules/fulfillment/application/read-fulfillment.ts";
import { buildFulfillmentEvent } from "../../src/messaging/events.ts";
import { discloseLocation } from "../../src/modules/fulfillment/application/disclose-location.ts";

test(
  "property: collector grants always bind their own consent and expiry or replacement denies the next disclosure",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const row = await f.create();
      await f.authorize();
      f.clients.membershipMap.set(f.actors.replacement.userId, [
        {
          organizationId: f.ids.ngo,
          role: "NGO_STAFF",
          status: "ACTIVE",
          organizationStatus: "VERIFIED",
          organizationType: "NGO",
        },
      ]);
      await fc.assert(
        fc.asyncProperty(
          fc.boolean(),
          fc.boolean(),
          async (replacement, expire) => {
            const collector = replacement ? f.actors.replacement : f.actors.ngo;
            const other = replacement ? f.actors.ngo : f.actors.replacement;
            await f.command(f.actors.ngo, row.id, "collector", {
              collectorUserId: collector.userId,
            });
            const grant = await f.prisma.locationAccessGrant.findFirstOrThrow({
              where: {
                fulfillmentId: row.id,
                authorizedUserId: collector.userId,
                revokedAt: null,
              },
              include: { consentRecord: true },
            });
            assert.equal(grant.consentRecord.fulfillmentId, row.id);
            assert.equal(grant.consentRecord.purpose, grant.purpose);
            assert.equal(grant.consentRecord.kind, "DONOR_APPROVAL_REFERENCE");
            assert.deepEqual(
              await discloseLocation(
                f.service,
                collector,
                f.ids.reservation,
                false,
                randomUUID(),
              ),
              f.clients.pickups.get(f.ids.donation),
            );
            if (expire) f.advance(601000);
            else
              await f.command(f.actors.ngo, row.id, "collector", {
                collectorUserId: other.userId,
              });
            await assert.rejects(
              discloseLocation(
                f.service,
                collector,
                f.ids.reservation,
                false,
                randomUUID(),
              ),
              (error: unknown) =>
                error instanceof AppError &&
                error.code === "ACCESS_GRANT_INVALID",
            );
          },
        ),
        { numRuns: 100 },
      );
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "property: transaction failure rolls back aggregate, history, inbox, audit and every outbox row together",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const row = await f.create();
      const audits = await f.prisma.auditEvent.count({
        where: { resource: row.id },
      });
      const outboxWhere = {
        payload: { path: ["aggregateId"], equals: row.id },
      };
      const published = await f.prisma.outbox.count({ where: outboxWhere });
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 1, max: 10 }), async (quantity) => {
          const event = f.event(
            "DonationPaused",
            { donationId: f.ids.donation },
            2,
          );
          const failure = new Error("Synthetic rollback after all effects.");
          await assert.rejects(
            f.service.uow.run(async ({ tx, audit, outbox }) => {
              await tx.fulfillment.update({
                where: { id: row.id },
                data: {
                  handedOverQuantity: quantity,
                  version: { increment: 1 },
                },
              });
              await tx.fulfillmentStatusHistory.create({
                data: {
                  fulfillmentId: row.id,
                  fromStatus: "CREATED",
                  toStatus: "CREATED",
                  actor: "synthetic",
                  aggregateVersion: 2,
                },
              });
              await tx.inbox.create({
                data: {
                  eventId: event.eventId,
                  consumer: "fulfillment-service",
                },
              });
              await audit.record({
                actor: f.actors.ngo.userId,
                action: "fulfillment.test",
                resource: row.id,
                outcome: "SUCCESS",
                correlationId: event.correlationId,
              });
              await outbox.add(
                buildFulfillmentEvent(
                  "IncidentOpened",
                  row.id,
                  {
                    fulfillmentId: row.id,
                    incidentId: randomUUID(),
                    type: "OTHER",
                    aggregateVersion: 2,
                  },
                  event.correlationId,
                ),
              );
              throw failure;
            }),
            (error: unknown) => error === failure,
          );
          const current = await f.prisma.fulfillment.findUniqueOrThrow({
            where: { id: row.id },
          });
          assert.equal(current.version, 1);
          assert.equal(current.handedOverQuantity, null);
          assert.equal(
            await f.prisma.inbox.count({
              where: {
                eventId: event.eventId,
                consumer: "fulfillment-service",
              },
            }),
            0,
          );
          assert.equal(
            await f.prisma.auditEvent.count({ where: { resource: row.id } }),
            audits,
          );
          assert.equal(
            await f.prisma.outbox.count({ where: outboxWhere }),
            published,
          );
          assert.equal(
            await f.prisma.fulfillmentStatusHistory.count({
              where: { fulfillmentId: row.id },
            }),
            1,
          );
        }),
        { numRuns: 100 },
      );
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "property: event replays and stale versions cannot duplicate creation or regress authorization",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const accepted = f.accepted();
      await consumeFulfillmentEvent(f.service, accepted);
      await f.authorize();
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 1, max: 3 }), async (copies) => {
          await Promise.all(
            Array.from({ length: copies }, () =>
              consumeFulfillmentEvent(f.service, accepted),
            ),
          );
          await consumeFulfillmentEvent(
            f.service,
            f.event(
              "PickupDetailsAuthorized",
              {
                reservationId: f.ids.reservation,
                consentPolicyVersion: "stale",
              },
              1,
            ),
          );
          assert.equal(
            await f.prisma.fulfillment.count({
              where: { reservationId: f.ids.reservation },
            }),
            1,
          );
          assert.equal(
            (
              await f.prisma.pickupAuthorization.findUniqueOrThrow({
                where: { reservationId: f.ids.reservation },
              })
            ).policyVersion,
            "synthetic-v1",
          );
        }),
        { numRuns: 100 },
      );
    } finally {
      await f.cleanup();
    }
  },
);
test(
  "property: arbitrary caller IDs never read another tenant and only platform admin resolves holds",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const row = await f.create();
      const base = await f.http();
      const opened = await f.command(f.actors.ngo, row.id, "incidents", {
        type: "OTHER",
        reason: "Synthetic custody concern.",
      });
      assert.equal(opened["isHeld"], true);
      const incident = await f.prisma.incident.findFirstOrThrow({
        where: { fulfillmentId: row.id },
      });
      await fc.assert(
        fc.asyncProperty(fc.uuid(), async (userId) => {
          f.clients.accounts.set(userId, {
            active: true,
            platformAdmin: false,
          });
          f.clients.membershipMap.set(userId, [
            {
              organizationId: f.ids.unrelated,
              role: "NGO_ADMIN",
              status: "ACTIVE",
              organizationStatus: "VERIFIED",
              organizationType: "NGO",
            },
          ]);
          try {
            await assert.rejects(
              readFulfillment(
                f.service,
                { userId, platformAdmin: true },
                row.id,
              ),
              (e: unknown) => e instanceof AppError && e.code === "NOT_FOUND",
            );
            await assert.rejects(
              f.command(f.actors.ngo, row.id, "resolve", {
                incidentId: incident.id,
                outcome: "RESUME",
                reason: "Not an administrator.",
              }),
              (e: unknown) => e instanceof AppError && e.code === "FORBIDDEN",
            );
            const internal = await fetch(
              `${base}/internal/v1/fulfillments/by-reservation/${f.ids.reservation}`,
              {
                headers: { authorization: `Bearer ${userId}` },
              },
            );
            assert.equal(internal.status, 401);
          } finally {
            f.clients.accounts.delete(userId);
            f.clients.membershipMap.delete(userId);
          }
        }),
        { numRuns: 100 },
      );
    } finally {
      await f.cleanup();
    }
  },
);
test(
  "property: repeated assignment and reassignment commands leave exactly one current assignment",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const { taskId } = await f.assign();
      let committed = 0;
      await fc.assert(
        fc.asyncProperty(fc.boolean(), async (replacement) => {
          const outcomes = await Promise.allSettled(
            [f.actors.operator, f.actors.replacement].map((operator) =>
              f.command(
                f.actors.admin,
                taskId,
                "reassign",
                {
                  operatorUserId: replacement
                    ? operator.userId
                    : f.actors.operator.userId,
                  partnerOrgId: f.ids.partner,
                  reason: "Synthetic operator rotation.",
                },
                randomUUID(),
                true,
              ),
            ),
          );
          assert.ok(outcomes.some((outcome) => outcome.status === "fulfilled"));
          for (const outcome of outcomes) {
            if (outcome.status === "fulfilled") committed += 1;
            else
              assert.ok(
                outcome.reason instanceof AppError &&
                  outcome.reason.code === "ASSIGNMENT_CONFLICT",
              );
          }
          assert.equal(
            await f.prisma.assignment.count({
              where: { deliveryTaskId: taskId, endedAt: null },
            }),
            1,
          );
        }),
        { numRuns: 100 },
      );
      const row = await f.prisma.fulfillment.findUniqueOrThrow({
        where: { reservationId: f.ids.reservation },
      });
      const history = await f.prisma.fulfillmentStatusHistory.findMany({
        where: { fulfillmentId: row.id },
        orderBy: [
          { occurredAt: "asc" },
          { aggregateVersion: "asc" },
          { id: "asc" },
        ],
      });
      assert.equal(history.length, committed + 2);
      assert.deepEqual(
        history.map((h) => h.aggregateVersion),
        Array.from({ length: committed + 2 }, (_, index) => index + 1),
      );
    } finally {
      await f.cleanup();
    }
  },
);
test(
  "property: corrections append independent immutable facts; every prior correction remains unchanged",
  { skip: skipDatabase },
  async () => {
    assert.ok(runtimeUrl);
    const f = await fixture();
    try {
      const row = await f.selfPickup();
      await f.command(f.actors.donor, row.id, "handover", { quantity: "10" });
      await f.command(f.actors.ngo, row.id, "receipt", { quantity: "10" });
      let count = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 10000 }),
          async (thousandths) => {
            const quantity = (thousandths / 1000).toFixed(3);
            await f.command(f.actors.admin, row.id, "quantity-correction", {
              quantity,
              reason: "Synthetic receipt correction.",
            });
            count += 1;
            assert.equal(
              await f.prisma.quantityAdjustment.count({
                where: { fulfillmentId: row.id },
              }),
              count,
            );
            assert.equal(
              (
                await f.prisma.fulfillment.findUniqueOrThrow({
                  where: { id: row.id },
                })
              ).verifiedCompletedQuantity?.toFixed(3),
              quantity,
            );
          },
        ),
        { numRuns: 100 },
      );
      await withTransaction(runtimeUrl, async (db) => {
        await expectSqlState(
          db,
          "42501",
          "UPDATE quantity_adjustment SET reason='rewritten' WHERE fulfillment_id=$1",
          [row.id],
        );
        await expectSqlState(
          db,
          "42501",
          "DELETE FROM quantity_adjustment WHERE fulfillment_id=$1",
          [row.id],
        );
      });
      assert.equal(
        await f.prisma.outbox.count({
          where: {
            eventType: "DonationCompleted",
            payload: { path: ["aggregateId"], equals: row.id },
          },
        }),
        1,
      );
    } finally {
      await f.cleanup();
    }
  },
);
test(
  "property: database append-only quantity adjustments reject mutation for arbitrary bounded quantities",
  { skip: skipDatabase },
  async () => {
    assert.ok(runtimeUrl);
    await withTransaction(runtimeUrl, async (db) => {
      const id = await insertFulfillment(db);
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 10000 }),
          async (quantity) => {
            await db.query(
              "INSERT INTO quantity_adjustment(fulfillment_id,before_value,after_value,reason,actor_user_id) VALUES($1,1,$2,'synthetic',$3)",
              [id, quantity / 1000, randomUUID()],
            );
            await expectSqlState(
              db,
              "42501",
              "UPDATE quantity_adjustment SET after_value=$2 WHERE fulfillment_id=$1",
              [id, quantity / 1000],
            );
            await expectSqlState(
              db,
              "42501",
              "DELETE FROM quantity_adjustment WHERE fulfillment_id=$1",
              [id],
            );
          },
        ),
        { numRuns: 100 },
      );
    });
  },
);
