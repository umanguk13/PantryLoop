import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { fixture } from "../support/fixture.ts";
import { skipDatabase } from "../integration/db.ts";
import { consumeFulfillmentEvent } from "../../src/modules/fulfillment/application/consume-events.ts";
import { discloseLocation } from "../../src/modules/fulfillment/application/disclose-location.ts";

test(
  "late consent records no new grant outside the declared lifecycle trigger, and nonparty denials remain auditable",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const { row, taskId } = await f.assign();
      await f.command(
        f.actors.operator,
        taskId,
        "accept",
        {},
        randomUUID(),
        true,
      );
      await f.command(f.actors.donor, row.id, "consents", {
        kind: "DONOR_PICKUP_CONSENT",
        policyVersion: "synthetic-v1",
      });
      assert.equal(
        await f.prisma.locationAccessGrant.count({
          where: { fulfillmentId: row.id },
        }),
        0,
      );
      await assert.rejects(
        discloseLocation(
          f.service,
          f.actors.stranger,
          f.ids.reservation,
          false,
          randomUUID(),
        ),
        (error: unknown) =>
          error instanceof AppError && error.code === "NOT_FOUND",
      );
      const denial = await f.prisma.auditEvent.findFirstOrThrow({
        where: {
          actor: f.actors.stranger.userId,
          resource: f.ids.reservation,
          action: "fulfillment.disclosure",
          outcome: "DENIED",
        },
      });
      assert.deepEqual(denial.metadata, {
        grantId: null,
        reasonCode: "NOT_FOUND",
        deniedAttemptCount: 1,
      });
      await f.command(
        f.actors.admin,
        taskId,
        "reassign",
        {
          operatorUserId: f.actors.operator.userId,
          partnerOrgId: f.ids.partner,
          reason: "Re-accept after donor consent.",
        },
        randomUUID(),
        true,
      );
      await f.command(
        f.actors.operator,
        taskId,
        "accept",
        {},
        randomUUID(),
        true,
      );
      assert.equal(
        await f.prisma.locationAccessGrant.count({
          where: { fulfillmentId: row.id, revokedAt: null },
        }),
        1,
      );
    } finally {
      await f.cleanup();
    }
  },
);

for (const stage of [
  "CREATED",
  "FAILED_PICKUP",
  "RECEIPT_CONFIRMED",
] as const) {
  test(
    `platform incident termination is available at ${stage} without producing completion`,
    { skip: skipDatabase },
    async () => {
      const f = await fixture(
        "NGO_SELF_PICKUP",
        stage === "RECEIPT_CONFIRMED"
          ? { materialDiscrepancyThreshold: 0.1 }
          : {},
      );
      try {
        const row =
          stage === "RECEIPT_CONFIRMED"
            ? await f.selfPickup()
            : await f.create();
        if (stage === "CREATED")
          await f.command(f.actors.ngo, row.id, "incidents", {
            type: "OTHER",
            reason: "Synthetic custody concern.",
          });
        else if (stage === "FAILED_PICKUP")
          await f.command(f.actors.donor, row.id, "failure", {
            stage: "PICKUP",
            reason: "No collector available.",
          });
        else {
          await f.command(f.actors.donor, row.id, "handover", {
            quantity: "10",
          });
          await f.command(f.actors.ngo, row.id, "receipt", {
            quantity: "8",
            reason: "Two units rejected.",
          });
        }
        const incident = await f.prisma.incident.findFirstOrThrow({
          where: { fulfillmentId: row.id, resolvedAt: null },
        });
        const resolved = await f.command(f.actors.admin, row.id, "resolve", {
          incidentId: incident.id,
          outcome: "TERMINATE",
          reason: "Administrative termination.",
        });
        assert.equal(resolved["status"], "CANCELLED");
        assert.equal(
          await f.prisma.outbox.count({
            where: {
              eventType: "DonationCompleted",
              payload: { path: ["aggregateId"], equals: row.id },
            },
          }),
          0,
        );
      } finally {
        await f.cleanup();
      }
    },
  );
}
test(
  "a stale cancellation cannot override a newer accepted reservation and an unchanged eligible role keeps collector access",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const row = await f.create();
      await f.authorize();
      await f.command(f.actors.ngo, row.id, "collector", {
        collectorUserId: f.actors.ngo.userId,
      });
      await consumeFulfillmentEvent(
        f.service,
        f.event(
          "ReservationCancelled",
          { reservationId: f.ids.reservation },
          1,
        ),
      );
      const changed = {
        ...f.event("MembershipChanged", {
          organizationId: f.ids.ngo,
          userId: f.actors.ngo.userId,
          role: "NGO_STAFF",
          action: "ROLE_CHANGED",
        }),
        aggregateId: f.ids.ngo,
      };
      await consumeFulfillmentEvent(f.service, changed);
      assert.equal(
        (
          await f.prisma.fulfillment.findUniqueOrThrow({
            where: { id: row.id },
          })
        ).status,
        "COLLECTOR_DESIGNATED",
      );
      assert.equal(
        await f.prisma.locationAccessGrant.count({
          where: { fulfillmentId: row.id, revokedAt: null },
        }),
        1,
      );
    } finally {
      await f.cleanup();
    }
  },
);
test(
  "wrong-producer events fail before applying any state and assignment is denied while held",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      await assert.rejects(
        consumeFulfillmentEvent(f.service, {
          ...f.accepted(),
          producer: "unknown-service",
        }),
      );
      assert.equal(
        await f.prisma.fulfillment.count({
          where: { reservationId: f.ids.reservation },
        }),
        0,
      );
      const row = await f.create();
      assert.ok(row.deliveryTask);
      await f.command(f.actors.donor, row.id, "incidents", {
        type: "OTHER",
        reason: "Donor requested a safety check.",
      });
      await assert.rejects(
        f.command(
          f.actors.deliveryAdmin,
          row.deliveryTask.id,
          "claim",
          {},
          randomUUID(),
          true,
        ),
        (error: unknown) =>
          error instanceof AppError && error.code === "FULFILLMENT_ON_HOLD",
      );
      assert.equal(
        (
          await f.prisma.deliveryTask.findUniqueOrThrow({
            where: { id: row.deliveryTask.id },
          })
        ).claimedByOrgId,
        null,
      );
    } finally {
      await f.cleanup();
    }
  },
);
