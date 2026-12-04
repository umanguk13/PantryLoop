import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import fc from "fast-check";
import { fixture } from "../support/fixture.ts";
import { skipDatabase } from "../integration/db.ts";
import { AppError } from "@pantryloop/backend-common";

test(
  "property: each custody step preserves its own bound and requires a reason for every discrepancy",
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
      const pickup = await f.command(f.actors.operator, row.id, "otp", {
        purpose: "PICKUP",
      });
      await f.command(f.actors.donor, row.id, "pickup-confirmation", {
        code: String(pickup["code"]),
      });
      for (const step of [
        {
          actor: f.actors.donor,
          id: row.id,
          name: "handover",
          task: false,
          bound: 10,
          previous: 10,
          quantity: "9",
        },
        {
          actor: f.actors.operator,
          id: taskId,
          name: "pickup",
          task: true,
          bound: 9,
          previous: 9,
          quantity: "8",
        },
        {
          actor: f.actors.operator,
          id: taskId,
          name: "deliver",
          task: true,
          bound: 8,
          previous: 8,
          quantity: "7",
        },
        {
          actor: f.actors.ngo,
          id: row.id,
          name: "receipt",
          task: false,
          bound: 10,
          previous: 7,
          quantity: "6",
        },
      ] as const) {
        const code =
          step.name === "deliver"
            ? String(
                (
                  await f.command(f.actors.ngo, row.id, "otp", {
                    purpose: "DROPOFF",
                  })
                )["code"],
              )
            : undefined;
        await fc.assert(
          fc.asyncProperty(
            fc.integer({ min: 0, max: 10000 }),
            async (excess) => {
              await assert.rejects(
                f.command(
                  step.actor,
                  step.id,
                  step.name,
                  {
                    quantity:
                      excess === 0
                        ? "0"
                        : (step.bound + excess / 1000).toFixed(3),
                    ...(code ? { code } : {}),
                  },
                  randomUUID(),
                  step.task,
                ),
                (error: unknown) =>
                  error instanceof AppError &&
                  error.code === "VALIDATION_FAILED" &&
                  error.details?.["reasonCode"] === "QUANTITY_OUT_OF_RANGE",
              );
              await assert.rejects(
                f.command(
                  step.actor,
                  step.id,
                  step.name,
                  {
                    quantity: String(step.previous - 1),
                    ...(code ? { code } : {}),
                  },
                  randomUUID(),
                  step.task,
                ),
                (error: unknown) =>
                  error instanceof AppError &&
                  error.code === "DISCREPANCY_REASON_REQUIRED",
              );
            },
          ),
          { numRuns: 100 },
        );
        await f.command(
          step.actor,
          step.id,
          step.name,
          {
            quantity: step.quantity,
            reason: "Synthetic custody reconciliation.",
            ...(code ? { code } : {}),
          },
          randomUUID(),
          step.task,
        );
      }
      const completed = await f.prisma.fulfillment.findUniqueOrThrow({
        where: { id: row.id },
      });
      assert.deepEqual(
        [
          completed.reservedQuantity,
          completed.handedOverQuantity,
          completed.partnerCollectedQuantity,
          completed.deliveredQuantity,
          completed.recipientReceivedQuantity,
          completed.verifiedCompletedQuantity,
        ].map((quantity) => quantity?.toString()),
        ["10", "9", "8", "7", "6", "6"],
      );
      assert.equal(completed.status, "COMPLETED");
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "property: delivery replays produce zero primary impact; recipient receipt replays produce exactly one verified completion",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const { row, taskId } = await f.deliveryPickup();
      await f.command(
        f.actors.operator,
        taskId,
        "pickup",
        { quantity: "10" },
        randomUUID(),
        true,
      );
      const otp = await f.command(f.actors.ngo, row.id, "otp", {
        purpose: "DROPOFF",
      });
      const deliveryKey = randomUUID();
      const deliveryBody = { quantity: "10", code: String(otp["code"]) };
      await f.command(
        f.actors.operator,
        taskId,
        "deliver",
        deliveryBody,
        deliveryKey,
        true,
      );
      const completionWhere = {
        eventType: "DonationCompleted",
        payload: { path: ["aggregateId"], equals: row.id },
      };
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 1, max: 3 }), async (copies) => {
          await Promise.all(
            Array.from({ length: copies }, () =>
              f.command(
                f.actors.operator,
                taskId,
                "deliver",
                deliveryBody,
                deliveryKey,
                true,
              ),
            ),
          );
          assert.equal(
            await f.prisma.outbox.count({ where: completionWhere }),
            0,
          );
          assert.equal(
            (
              await f.prisma.fulfillment.findUniqueOrThrow({
                where: { id: row.id },
              })
            ).verifiedCompletedQuantity,
            null,
          );
        }),
        { numRuns: 100 },
      );
      const receiptKey = randomUUID();
      const receiptBody = {
        quantity: "8",
        reason: "Two units rejected by the recipient.",
      };
      await f.command(f.actors.ngo, row.id, "receipt", receiptBody, receiptKey);
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 1, max: 3 }), async (copies) => {
          await Promise.all(
            Array.from({ length: copies }, () =>
              f.command(
                f.actors.ngo,
                row.id,
                "receipt",
                receiptBody,
                receiptKey,
              ),
            ),
          );
          assert.equal(
            await f.prisma.outbox.count({ where: completionWhere }),
            1,
          );
          const state = await f.prisma.fulfillment.findUniqueOrThrow({
            where: { id: row.id },
          });
          assert.equal(state.status, "COMPLETED");
          assert.equal(state.deliveredQuantity?.toString(), "10");
          assert.equal(state.verifiedCompletedQuantity?.toString(), "8");
        }),
        { numRuns: 100 },
      );
      const completion = await f.prisma.outbox.findFirstOrThrow({
        where: completionWhere,
      });
      assert.ok(
        completion.payload &&
          typeof completion.payload === "object" &&
          !Array.isArray(completion.payload),
      );
      const payload = completion.payload["payload"];
      assert.ok(
        payload && typeof payload === "object" && !Array.isArray(payload),
      );
      assert.equal(payload["completionId"], row.id);
      assert.equal(payload["verifiedQuantity"], "8");
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "property: reissued OTP material is confined to the OTP row and first authorized response",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const row = await f.create();
      await f.authorize();
      await f.command(f.actors.ngo, row.id, "collector", {
        collectorUserId: f.actors.ngo.userId,
      });
      await fc.assert(
        fc.asyncProperty(fc.constantFrom("PICKUP"), async (purpose) => {
          const issued = await f.command(f.actors.ngo, row.id, "otp", {
            purpose,
          });
          const otp = await f.prisma.otp.findUniqueOrThrow({
            where: { id: String(issued["otpId"]) },
          });
          const external = JSON.stringify({
            outbox: await f.prisma.outbox.findMany({
              where: { payload: { path: ["aggregateId"], equals: row.id } },
            }),
            audit: await f.prisma.auditEvent.findMany({
              where: { resource: row.id },
            }),
            idempotency: await f.prisma.idempotencyRecord.findMany({
              where: { userId: f.actors.ngo.userId },
            }),
          });
          assert.ok(!external.includes(JSON.stringify(issued["code"])));
          assert.ok(!external.includes(otp.codeHash));
          assert.equal(
            await f.prisma.otp.count({
              where: {
                fulfillmentId: row.id,
                consumedAt: null,
                invalidatedAt: null,
              },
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
