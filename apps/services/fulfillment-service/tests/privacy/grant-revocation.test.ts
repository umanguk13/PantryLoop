import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fixture } from "../support/fixture.ts";
import { skipDatabase } from "../integration/db.ts";
import { discloseLocation } from "../../src/modules/fulfillment/application/disclose-location.ts";
import { consumeFulfillmentEvent } from "../../src/modules/fulfillment/application/consume-events.ts";

for (const trigger of [
  "reassignment",
  "member-removal",
  "organization-suspension",
  "cancellation",
  "failure",
  "expiry",
  "hold",
  "completion",
] as const) {
  test(
    `the very next disclosure fails after ${trigger}`,
    { skip: skipDatabase },
    async () => {
      const f = await fixture("DELIVERY_PARTNER");
      try {
        const { row, taskId } = await f.assign();
        await f.command(f.actors.donor, row.id, "consents", {
          kind: "DONOR_PICKUP_CONSENT",
          policyVersion: "synthetic-v1",
        });
        await f.command(
          f.actors.operator,
          taskId,
          "accept",
          {},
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
          f.clients.pickups.get(f.ids.donation),
        );
        switch (trigger) {
          case "reassignment":
            await f.command(
              f.actors.admin,
              taskId,
              "reassign",
              {
                operatorUserId: f.actors.replacement.userId,
                partnerOrgId: f.ids.partner,
                reason: "Operator changed.",
              },
              randomUUID(),
              true,
            );
            break;
          case "member-removal":
            f.clients.membershipMap.set(f.actors.operator.userId, []);
            await consumeFulfillmentEvent(
              f.service,
              f.event("MembershipChanged", {
                organizationId: f.ids.partner,
                userId: f.actors.operator.userId,
                role: "DELIVERY_OPERATOR",
                action: "REMOVED",
              }),
            );
            break;
          case "organization-suspension":
            await consumeFulfillmentEvent(
              f.service,
              f.event("OrganizationSuspended", {
                organizationId: f.ids.partner,
                previousStatus: "VERIFIED",
              }),
            );
            break;
          case "cancellation":
            await consumeFulfillmentEvent(
              f.service,
              f.event(
                "ReservationCancelled",
                { reservationId: f.ids.reservation },
                4,
              ),
            );
            break;
          case "failure":
            await f.command(f.actors.operator, row.id, "failure", {
              stage: "PICKUP",
              reason: "Pickup failed.",
            });
            break;
          case "expiry":
            f.advance(601000);
            break;
          case "hold":
            await f.command(f.actors.donor, row.id, "incidents", {
              type: "OTHER",
              reason: "Custody check requested.",
            });
            break;
          case "completion": {
            const pickup = await f.command(f.actors.operator, row.id, "otp", {
              purpose: "PICKUP",
            });
            await f.command(f.actors.donor, row.id, "pickup-confirmation", {
              code: String(pickup["code"]),
            });
            await f.command(f.actors.donor, row.id, "handover", {
              quantity: "10",
            });
            await f.command(
              f.actors.operator,
              taskId,
              "pickup",
              { quantity: "10" },
              randomUUID(),
              true,
            );
            const dropoff = await f.command(f.actors.ngo, row.id, "otp", {
              purpose: "DROPOFF",
            });
            await f.command(
              f.actors.operator,
              taskId,
              "deliver",
              { quantity: "10", code: String(dropoff["code"]) },
              randomUUID(),
              true,
            );
            await f.command(f.actors.ngo, row.id, "receipt", {
              quantity: "10",
            });
            break;
          }
        }
        await assert.rejects(
          discloseLocation(
            f.service,
            f.actors.operator,
            taskId,
            true,
            randomUUID(),
          ),
        );
        const active = await f.prisma.locationAccessGrant.count({
          where: {
            fulfillmentId: row.id,
            authorizedUserId: f.actors.operator.userId,
            revokedAt: null,
            expiresAt: { gt: f.service.now() },
          },
        });
        assert.equal(active, 0);
      } finally {
        await f.cleanup();
      }
    },
  );
}
