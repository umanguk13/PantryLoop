import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { fixture } from "../support/fixture.ts";
import { skipDatabase } from "../integration/db.ts";

test(
  "racing assignment commands commit one winner and return ASSIGNMENT_CONFLICT for the loser",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const row = await f.create();
      assert.ok(row.deliveryTask);
      const id = row.deliveryTask.id;
      const results = await Promise.allSettled(
        [f.actors.operator, f.actors.replacement].map((actor) =>
          f.command(
            f.actors.admin,
            id,
            "assign",
            { operatorUserId: actor.userId, partnerOrgId: f.ids.partner },
            randomUUID(),
            true,
          ),
        ),
      );
      assert.equal(
        results.filter((r) => r.status === "fulfilled").length,
        1,
        results
          .filter((r) => r.status === "rejected")
          .map((r) => String(r.reason))
          .join("\n"),
      );
      const loser = results.find((r) => r.status === "rejected");
      assert.ok(
        loser?.status === "rejected" && loser.reason instanceof AppError,
      );
      assert.equal(loser.reason.code, "ASSIGNMENT_CONFLICT");
      assert.equal(
        await f.prisma.assignment.count({
          where: { deliveryTaskId: id, endedAt: null },
        }),
        1,
      );
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "competing verified delivery organizations can claim once and the loser sees ASSIGNMENT_CONFLICT",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const row = await f.create();
      assert.ok(row.deliveryTask);
      f.clients.membershipMap.set(f.actors.stranger.userId, [
        {
          organizationId: f.ids.unrelated,
          role: "DELIVERY_ADMIN",
          organizationType: "DELIVERY_PARTNER",
          status: "ACTIVE",
          organizationStatus: "VERIFIED",
        },
      ]);
      const id = row.deliveryTask.id;
      const results = await Promise.allSettled(
        [f.actors.deliveryAdmin, f.actors.stranger].map((actor) =>
          f.command(actor, id, "claim", {}, randomUUID(), true),
        ),
      );
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      const loser = results.find((r) => r.status === "rejected");
      assert.ok(
        loser?.status === "rejected" && loser.reason instanceof AppError,
      );
      assert.equal(loser.reason.code, "ASSIGNMENT_CONFLICT");
      assert.equal(
        await f.prisma.assignment.count({
          where: { deliveryTaskId: id, endedAt: null },
        }),
        0,
      );
      assert.notEqual(
        (await f.prisma.deliveryTask.findUniqueOrThrow({ where: { id } }))
          .claimedByOrgId,
        null,
      );
    } finally {
      await f.cleanup();
    }
  },
);
