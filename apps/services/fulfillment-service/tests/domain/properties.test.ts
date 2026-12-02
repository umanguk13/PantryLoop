import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { Prisma } from "../../src/modules/fulfillment/infrastructure/prisma/generated/client.ts";
import {
  checkQuantityBound,
  requiresReconciliationReason,
} from "../../src/modules/fulfillment/domain/quantity-ledger.ts";
import { isHeld } from "../../src/modules/fulfillment/domain/hold.ts";
import { verifyOtp } from "../../src/modules/fulfillment/domain/otp.ts";
import {
  decideDisclosure,
  type DisclosureContext,
} from "../../src/modules/fulfillment/domain/grant-decision.ts";
import {
  nextFulfillmentStatus,
  type FulfillmentAction,
  type FulfillmentStatus,
} from "../../src/modules/fulfillment/domain/fulfillment-status.ts";
import { canComplete } from "../../src/modules/fulfillment/domain/completion.ts";

test("property: arbitrary custody command sequences never skip receipt or revive a completed/cancelled aggregate", () => {
  const action = fc.constantFrom<FulfillmentAction>(
    "create",
    "designateCollector",
    "replaceCollector",
    "assignOperator",
    "operatorAccept",
    "operatorDecline",
    "reassignOperator",
    "confirmPickup",
    "confirmHandover",
    "confirmPartnerPickup",
    "confirmDropoff",
    "confirmReceipt",
    "complete",
    "cancelUpstream",
    "terminateByIncident",
    "reportFailedPickup",
    "reportFailedDelivery",
    "reopen",
  );
  fc.assert(
    fc.property(
      fc.constantFrom("NGO_SELF_PICKUP" as const, "DELIVERY_PARTNER" as const),
      fc.array(action, { maxLength: 100 }),
      (mode, actions) => {
        let status: FulfillmentStatus | null = null;
        let receiptRecorded = false;
        for (const command of ["create" as const, ...actions]) {
          const next = nextFulfillmentStatus(status, command, mode);
          if (typeof next !== "string") continue;
          if (status === "COMPLETED" || status === "CANCELLED")
            assert.fail("A terminal aggregate was revived.");
          if (next === "RECEIPT_CONFIRMED") receiptRecorded = true;
          if (next === "COMPLETED") {
            assert.equal(receiptRecorded, true);
            assert.equal(command, "complete");
          }
          status = next;
        }
      },
    ),
    { numRuns: 1000 },
  );
});
test("property: completion requires positive recipient-confirmed quantities, no hold and no prior marker", () => {
  fc.assert(
    fc.property(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.integer({ min: -10, max: 10 }),
      (receipt, held, emitted, quantity) => {
        const decimal = new Prisma.Decimal(quantity);
        const result = canComplete({
          status: receipt ? "RECEIPT_CONFIRMED" : "DELIVERED",
          isHeld: held,
          recipientReceivedQuantity: decimal,
          verifiedCompletedQuantity: decimal,
          donationCompletedEmittedAt: emitted ? new Date() : null,
        });
        assert.equal(result, receipt && !held && !emitted && quantity > 0);
      },
    ),
    { numRuns: 1000 },
  );
});

test("property: thousandth-unit quantities require reconciliation exactly when different and never exceed custody bounds", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 999999999 }),
      fc.integer({ min: 0, max: 1000000000 }),
      (a, b) => {
        const bound = new Prisma.Decimal(a).div(1000);
        const quantity = new Prisma.Decimal(b).div(1000);
        assert.equal(
          checkQuantityBound(quantity, bound),
          b > 0 && b <= a ? "OK" : "QUANTITY_OUT_OF_RANGE",
        );
        assert.equal(requiresReconciliationReason(quantity, bound), a !== b);
      },
    ),
    { numRuns: 1000 },
  );
});
test("property: no number of resolved incidents overrides a persisted donation safety pause", () => {
  fc.assert(
    fc.property(fc.nat({ max: 10000 }), fc.boolean(), (incidents, paused) =>
      assert.equal(isHeld(incidents, paused), incidents > 0 || paused),
    ),
    { numRuns: 1000 },
  );
});
test("property: expiry, invalidation, consumption and exhaustion always dominate a correct OTP", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 100 }),
      fc.nat({ max: 10 }),
      fc.boolean(),
      fc.boolean(),
      (max, attempts, consumed, invalidated) => {
        const now = new Date("2026-01-01T00:00:00Z");
        const record = {
          purpose: "PICKUP" as const,
          codeHash: "synthetic",
          issuedAt: new Date(now.getTime() - 1000),
          expiresAt: new Date(now.getTime() + 1000),
          attempts,
          maxAttempts: max,
          consumedAt: consumed ? now : null,
          invalidatedAt: invalidated ? now : null,
        };
        const actual = verifyOtp(record, "synthetic", now, () => true);
        assert.equal(
          actual,
          consumed || invalidated
            ? "OTP_INVALID"
            : attempts >= max
              ? "OTP_ATTEMPTS_EXCEEDED"
              : "VERIFIED",
        );
        assert.notEqual(
          verifyOtp(
            { ...record, expiresAt: now },
            "synthetic",
            now,
            () => true,
          ),
          "VERIFIED",
        );
      },
    ),
    { numRuns: 1000 },
  );
});
test("property: disclosure requires every live condition; any revoked or expired grant fails immediately", () => {
  const flag = fc.boolean();
  fc.assert(
    fc.property(
      fc.record({
        party: flag,
        active: flag,
        membership: flag,
        role: flag,
        verified: flag,
        reservation: flag,
        notHeld: flag,
        collector: flag,
        consent: flag,
        notRevoked: flag,
      }),
      (bits) => {
        const now = new Date("2026-01-01T00:00:00Z");
        const grant = {
          exists: true,
          authorizedUserId: "synthetic",
          purpose: "SELF_PICKUP_ADDRESS" as const,
          hasConsentRecord: bits.consent,
          revokedAt: bits.notRevoked ? null : now,
          expiresAt: new Date(now.getTime() + 1000),
        };
        const ctx: DisclosureContext = {
          callerUserId: "synthetic",
          callerIsPartyOfFulfillment: bits.party,
          callerAccountActive: bits.active,
          callerMembershipActive: bits.membership,
          callerRoleAllowed: bits.role,
          organizationStatus: bits.verified ? "VERIFIED" : "SUSPENDED",
          reservationStatus: bits.reservation ? "ACCEPTED" : "CANCELLED",
          fulfillmentStatus: "COLLECTOR_DESIGNATED",
          isHeld: !bits.notHeld,
          isDesignatedCollector: bits.collector,
          isAssignedOperator: false,
          purpose: "SELF_PICKUP_ADDRESS",
          now,
          grant,
        };
        assert.equal(
          decideDisclosure(ctx) === "ALLOW",
          Object.values(bits).every(Boolean),
        );
        assert.notEqual(
          decideDisclosure({ ...ctx, grant: { ...grant, revokedAt: now } }),
          "ALLOW",
        );
        assert.notEqual(
          decideDisclosure({ ...ctx, grant: { ...grant, expiresAt: now } }),
          "ALLOW",
        );
      },
    ),
    { numRuns: 1000 },
  );
});
