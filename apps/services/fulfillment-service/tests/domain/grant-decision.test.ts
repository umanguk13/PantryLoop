import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decideDisclosure,
  type DisclosureContext,
} from "../../src/modules/fulfillment/domain/grant-decision.ts";

const now = new Date("2026-12-02T10:00:00Z");
const context: DisclosureContext = {
  callerUserId: "collector",
  callerIsPartyOfFulfillment: true,
  callerAccountActive: true,
  callerMembershipActive: true,
  callerRoleAllowed: true,
  organizationStatus: "VERIFIED",
  reservationStatus: "ACCEPTED",
  fulfillmentStatus: "COLLECTOR_DESIGNATED",
  isHeld: false,
  isDesignatedCollector: true,
  isAssignedOperator: false,
  purpose: "SELF_PICKUP_ADDRESS",
  grant: {
    exists: true,
    authorizedUserId: "collector",
    purpose: "SELF_PICKUP_ADDRESS",
    revokedAt: null,
    expiresAt: new Date(now.getTime() + 1000),
    hasConsentRecord: true,
  },
  now,
};

test("self-pickup disclosure requires every live authorization condition", () => {
  assert.equal(decideDisclosure(context), "ALLOW");
  const denials: readonly Partial<DisclosureContext>[] = [
    { callerAccountActive: false },
    { callerMembershipActive: false },
    { callerRoleAllowed: false },
    { organizationStatus: "SUSPENDED" },
    { reservationStatus: "CANCELLED" },
    { reservationStatus: "RESERVED" },
    { isDesignatedCollector: false },
    { grant: null },
    { fulfillmentStatus: "HANDED_OVER" },
    { fulfillmentStatus: "COMPLETED" },
    { now: new Date(Number.NaN) },
  ];
  for (const patch of denials)
    assert.equal(
      decideDisclosure({ ...context, ...patch }),
      "ACCESS_GRANT_INVALID",
    );
  assert.ok(context.grant);
  for (const patch of [
    { exists: false },
    { authorizedUserId: "other-member" },
    { purpose: "DELIVERY_PICKUP_ADDRESS" as const },
    { revokedAt: now },
    { expiresAt: now },
    { expiresAt: new Date(Number.NaN) },
    { hasConsentRecord: false },
  ])
    assert.equal(
      decideDisclosure({ ...context, grant: { ...context.grant, ...patch } }),
      "ACCESS_GRANT_INVALID",
    );
  assert.equal(
    decideDisclosure({ ...context, isHeld: true }),
    "FULFILLMENT_ON_HOLD",
  );
  assert.equal(
    decideDisclosure({
      ...context,
      callerIsPartyOfFulfillment: false,
      isHeld: true,
    }),
    "FORBIDDEN",
  );
});

test("delivery grants disclose only the assigned operator's current custody-stage address", () => {
  assert.ok(context.grant);
  for (const [purpose, status] of [
    ["DELIVERY_PICKUP_ADDRESS", "OPERATOR_ACCEPTED"],
    ["DELIVERY_PICKUP_ADDRESS", "PICKUP_CONFIRMED"],
    ["DELIVERY_DROPOFF_ADDRESS", "PICKED_UP"],
  ] as const) {
    const delivery: DisclosureContext = {
      ...context,
      purpose,
      fulfillmentStatus: status,
      isDesignatedCollector: false,
      isAssignedOperator: true,
      grant: { ...context.grant, purpose },
    };
    assert.equal(decideDisclosure(delivery), "ALLOW");
    assert.equal(
      decideDisclosure({ ...delivery, isAssignedOperator: false }),
      "ACCESS_GRANT_INVALID",
    );
    assert.equal(
      decideDisclosure({ ...delivery, fulfillmentStatus: "DELIVERED" }),
      "ACCESS_GRANT_INVALID",
    );
  }
  assert.equal(
    decideDisclosure({
      ...context,
      isDesignatedCollector: false,
      isAssignedOperator: true,
    }),
    "ACCESS_GRANT_INVALID",
  );
});
