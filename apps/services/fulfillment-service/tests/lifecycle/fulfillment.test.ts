import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { fixture } from "../support/fixture.ts";
import { skipDatabase } from "../integration/db.ts";
import { consumeFulfillmentEvent } from "../../src/modules/fulfillment/application/consume-events.ts";
import { discloseLocation } from "../../src/modules/fulfillment/application/disclose-location.ts";
import { readFulfillment } from "../../src/modules/fulfillment/application/read-fulfillment.ts";

const code = (expected: string) => (error: unknown) =>
  error instanceof AppError && error.code === expected;

test(
  "self collection: authorization may arrive first, OTP returns once, handover/receipt complete without evidence",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      await f.authorize();
      const row = await f.create();
      await f.command(f.actors.ngo, row.id, "collector", {
        collectorUserId: f.actors.ngo.userId,
      });
      const details = await discloseLocation(
        f.service,
        f.actors.ngo,
        f.ids.reservation,
        false,
        randomUUID(),
      );
      assert.deepEqual(details, f.clients.pickups.get(f.ids.donation));
      const key = randomUUID();
      const otp = await f.command(
        f.actors.ngo,
        row.id,
        "otp",
        { purpose: "PICKUP" },
        key,
      );
      const replay = await f.command(
        f.actors.ngo,
        row.id,
        "otp",
        { purpose: "PICKUP" },
        key,
      );
      assert.match(String(otp["code"]), /^\d{6}$/);
      assert.equal(replay["code"], undefined);
      await f.command(f.actors.donor, row.id, "pickup-confirmation", {
        code: String(otp["code"]),
      });
      await f.command(f.actors.donor, row.id, "handover", { quantity: "10" });
      await assert.rejects(
        discloseLocation(
          f.service,
          f.actors.ngo,
          f.ids.reservation,
          false,
          randomUUID(),
        ),
        code("ACCESS_GRANT_INVALID"),
      );
      const receipt = await f.command(f.actors.ngo, row.id, "receipt", {
        quantity: "10",
      });
      assert.equal(receipt["status"], "COMPLETED");
      const history = await f.prisma.fulfillmentStatusHistory.findMany({
        where: { fulfillmentId: row.id },
        orderBy: [
          { occurredAt: "asc" },
          { aggregateVersion: "asc" },
          { id: "asc" },
        ],
      });
      assert.deepEqual(
        history.map((h) => h.toStatus),
        [
          "CREATED",
          "COLLECTOR_DESIGNATED",
          "PICKUP_CONFIRMED",
          "HANDED_OVER",
          "RECEIPT_CONFIRMED",
          "COMPLETED",
        ],
      );
      assert.equal(
        await f.prisma.evidenceItem.count({ where: { fulfillmentId: row.id } }),
        0,
      );
      const material = JSON.stringify(
        await f.prisma.outbox.findMany({
          where: { payload: { path: ["aggregateId"], equals: row.id } },
        }),
      );
      assert.ok(!material.includes(String(otp["code"])));
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "delivery lifecycle maintains separate quantities and produces no impact before recipient receipt",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const { row, taskId } = await f.deliveryPickup();
      await f.command(
        f.actors.operator,
        taskId,
        "pickup",
        { quantity: "9", reason: "One unit not collected." },
        randomUUID(),
        true,
      );
      assert.deepEqual(
        await discloseLocation(
          f.service,
          f.actors.operator,
          taskId,
          true,
          randomUUID(),
        ),
        f.clients.dropoffs.get(f.ids.ngo),
      );
      const otp = await f.command(f.actors.ngo, row.id, "otp", {
        purpose: "DROPOFF",
      });
      await f.command(
        f.actors.operator,
        taskId,
        "deliver",
        {
          quantity: "8",
          code: String(otp["code"]),
          reason: "One unit lost in transit.",
        },
        randomUUID(),
        true,
      );
      assert.equal(
        await f.prisma.outbox.count({
          where: {
            eventType: "DonationCompleted",
            payload: { path: ["aggregateId"], equals: row.id },
          },
        }),
        0,
      );
      await assert.rejects(
        f.command(f.actors.ngo, row.id, "receipt", { quantity: "7" }),
        code("DISCREPANCY_REASON_REQUIRED"),
      );
      const complete = await f.command(f.actors.ngo, row.id, "receipt", {
        quantity: "7",
        reason: "One unit rejected at receipt.",
      });
      assert.equal(complete["handedOverQuantity"], "10");
      assert.equal(complete["partnerCollectedQuantity"], "9");
      assert.equal(complete["deliveredQuantity"], "8");
      assert.equal(complete["recipientReceivedQuantity"], "7");
      assert.equal(complete["verifiedCompletedQuantity"], "7");
      await f.command(f.actors.admin, row.id, "quantity-correction", {
        quantity: "6.5",
        reason: "Recipient corrected the recorded amount.",
      });
      assert.equal(
        await f.prisma.quantityAdjustment.count({
          where: { fulfillmentId: row.id },
        }),
        1,
      );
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
  "failed OTP attempts commit and lock atomically; success invalidates replay and reissue invalidates old code",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const row = await f.create();
      await f.authorize();
      await f.command(f.actors.ngo, row.id, "collector", {
        collectorUserId: f.actors.ngo.userId,
      });
      const otp = await f.command(f.actors.ngo, row.id, "otp", {
        purpose: "PICKUP",
      });
      const wrong = String(otp["code"]) === "000000" ? "999999" : "000000";
      await assert.rejects(
        f.command(f.actors.donor, row.id, "pickup-confirmation", {
          code: wrong,
        }),
        code("OTP_INVALID"),
      );
      await assert.rejects(
        f.command(f.actors.donor, row.id, "pickup-confirmation", {
          code: wrong,
        }),
        code("OTP_INVALID"),
      );
      await assert.rejects(
        f.command(f.actors.donor, row.id, "pickup-confirmation", {
          code: wrong,
        }),
        code("OTP_ATTEMPTS_EXCEEDED"),
      );
      await assert.rejects(
        f.command(f.actors.donor, row.id, "pickup-confirmation", {
          code: String(otp["code"]),
        }),
        code("OTP_ATTEMPTS_EXCEEDED"),
      );
      assert.equal(
        (
          await f.prisma.otp.findUniqueOrThrow({
            where: { id: String(otp["otpId"]) },
          })
        ).attempts,
        3,
      );
      const reissued = await f.command(f.actors.ngo, row.id, "otp", {
        purpose: "PICKUP",
      });
      await f.command(f.actors.donor, row.id, "pickup-confirmation", {
        code: String(reissued["code"]),
      });
      assert.equal(
        (
          await f.prisma.otp.findUniqueOrThrow({
            where: { id: String(otp["otpId"]) },
          })
        ).invalidatedAt !== null,
        true,
      );
      await assert.rejects(
        f.command(f.actors.donor, row.id, "pickup-confirmation", {
          code: String(reissued["code"]),
        }),
        code("INVALID_STATE_TRANSITION"),
      );
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "material discrepancy holds receipt; only platform resolution resumes the shared completion path",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("NGO_SELF_PICKUP", {
      materialDiscrepancyThreshold: 0.1,
    });
    try {
      const row = await f.selfPickup();
      await f.command(f.actors.donor, row.id, "handover", { quantity: "10" });
      const receipt = await f.command(f.actors.ngo, row.id, "receipt", {
        quantity: "8",
        reason: "Two units rejected.",
      });
      assert.equal(receipt["status"], "RECEIPT_CONFIRMED");
      assert.equal(receipt["isHeld"], true);
      const incident = await f.prisma.incident.findFirstOrThrow({
        where: { fulfillmentId: row.id, resolvedAt: null },
      });
      await assert.rejects(
        f.command(f.actors.ngo, row.id, "resolve", {
          incidentId: incident.id,
          outcome: "RESUME",
          reason: "Verified discrepancy.",
        }),
        code("FORBIDDEN"),
      );
      const result = await f.command(f.actors.admin, row.id, "resolve", {
        incidentId: incident.id,
        outcome: "RESUME",
        reason: "Verified discrepancy.",
      });
      assert.equal(result["status"], "COMPLETED");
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
  "cancellation before acceptance prevents resurrection, duplicate/stale authorization has no second effect",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      await consumeFulfillmentEvent(
        f.service,
        f.event(
          "ReservationCancelled",
          { reservationId: f.ids.reservation },
          4,
        ),
      );
      await f.create().then(
        () => assert.fail("Cancelled reservation was recreated."),
        (error: unknown) =>
          assert.ok(
            error instanceof Error &&
              error.name === "PrismaClientKnownRequestError",
          ),
      );
      await f.authorize();
      const authorization =
        await f.prisma.pickupAuthorization.findUniqueOrThrow({
          where: { reservationId: f.ids.reservation },
        });
      await consumeFulfillmentEvent(
        f.service,
        f.event(
          "PickupDetailsAuthorized",
          { reservationId: f.ids.reservation, consentPolicyVersion: "stale" },
          1,
        ),
      );
      assert.equal(
        (
          await f.prisma.pickupAuthorization.findUniqueOrThrow({
            where: { reservationId: f.ids.reservation },
          })
        ).policyVersion,
        authorization.policyVersion,
      );
      assert.equal(
        await f.prisma.fulfillment.count({
          where: { reservationId: f.ids.reservation },
        }),
        0,
      );
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "after-custody cancellation holds rather than erases custody and donation pause cannot be cleared by incident resolution",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const row = await f.selfPickup();
      await f.command(f.actors.donor, row.id, "handover", { quantity: "10" });
      await consumeFulfillmentEvent(
        f.service,
        f.event("DonationCancelled", { donationId: f.ids.donation }, 4),
      );
      let updated = await f.prisma.fulfillment.findUniqueOrThrow({
        where: { id: row.id },
      });
      assert.equal(updated.status, "HANDED_OVER");
      assert.equal(updated.isHeld, true);
      await consumeFulfillmentEvent(
        f.service,
        f.event("DonationPaused", { donationId: f.ids.donation }, 5),
      );
      const incident = await f.prisma.incident.findFirstOrThrow({
        where: { fulfillmentId: row.id, resolvedAt: null },
      });
      await f.command(f.actors.admin, row.id, "resolve", {
        incidentId: incident.id,
        outcome: "RESUME",
        reason: "Custody located.",
      });
      updated = await f.prisma.fulfillment.findUniqueOrThrow({
        where: { id: row.id },
      });
      assert.equal(updated.isHeld, true);
      await assert.rejects(
        readFulfillment(f.service, f.actors.stranger, row.id),
        code("NOT_FOUND"),
      );
    } finally {
      await f.cleanup();
    }
  },
);
