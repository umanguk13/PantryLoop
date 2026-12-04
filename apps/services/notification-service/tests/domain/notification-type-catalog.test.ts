import assert from "node:assert/strict";
import { test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import { buildDeepLink } from "../../src/modules/notification/domain/deep-link.ts";
import {
  findNotificationTypeDefinition,
  NOTIFICATION_TYPE_CATALOG,
} from "../../src/modules/notification/domain/notification-type-catalog.ts";
import { isRoleTargeted } from "../../src/modules/notification/domain/role-target.ts";
import { dummyPlaceholders } from "../../src/modules/notification/domain/validate-template.ts";
import type { PlatformRole } from "../../src/modules/notification/domain/notification-types.ts";

const ALL_ROLES: readonly PlatformRole[] = [
  "PLATFORM_ADMIN",
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
];

const ADMIN_ONLY_TYPES = new Set([
  "VERIFICATION_DECIDED",
  "ORGANIZATION_SUSPENDED",
  "ORGANIZATION_REACTIVATED",
  "MEMBERSHIP_CHANGED",
]);

const INVENTORY_TYPES = [
  "VERIFICATION_DECIDED",
  "ORGANIZATION_SUSPENDED",
  "ORGANIZATION_REACTIVATED",
  "MEMBERSHIP_CHANGED",
  "DONATION_PUBLISHED",
  "DONATION_PAUSED",
  "DONATION_CANCELLED",
  "RESERVATION_REJECTED",
  "DONATION_RESERVED",
  "RESERVATION_ACCEPTED",
  "RESERVATION_EXPIRED",
  "RESERVATION_CANCELLED",
  "PICKUP_DETAILS_AUTHORIZED",
] as const;

test("the catalog covers exactly the event consumption inventory", () => {
  assert.deepEqual(
    NOTIFICATION_TYPE_CATALOG.map((def) => def.notificationType).sort(),
    [...INVENTORY_TYPES].sort(),
  );
  for (const type of INVENTORY_TYPES) {
    assert.equal(findNotificationTypeDefinition(type)?.notificationType, type);
  }
  assert.equal(findNotificationTypeDefinition("UNKNOWN_TYPE"), undefined);
});

test("role targeting follows A-04 for every type and every platform role", () => {
  for (const def of NOTIFICATION_TYPE_CATALOG) {
    for (const role of ALL_ROLES) {
      const adminOnly = ADMIN_ONLY_TYPES.has(def.notificationType);
      const expected =
        role === "PLATFORM_ADMIN"
          ? false
          : adminOnly
            ? ["DONOR_ADMIN", "NGO_ADMIN", "DELIVERY_ADMIN"].includes(role)
            : true;
      assert.equal(
        isRoleTargeted(def, role),
        expected,
        `${def.notificationType} x ${role}`,
      );
    }
  }
});

test("every catalog entry has a safe category, link pattern and allow-list", () => {
  const categories = new Set([
    "RESERVATIONS",
    "VERIFICATION",
    "FULFILLMENT",
    "SYSTEM",
  ]);
  for (const def of NOTIFICATION_TYPE_CATALOG) {
    assert.ok(categories.has(def.category), def.notificationType);
    assert.ok(def.roleTarget.size > 0, def.notificationType);
    assert.ok(def.allowedPlaceholderFields.size > 0, def.notificationType);
    // Placeholder names themselves must not be on the forbidden list (PRV-005).
    assert.deepEqual(
      findPrivateData(
        Object.fromEntries(
          [...def.allowedPlaceholderFields].map((name) => [name, "x"]),
        ),
      ),
      [],
      def.notificationType,
    );
    // The fixed pattern builds a link from identifier-shaped dummy values (FR-024).
    const link = buildDeepLink(def, dummyPlaceholders(def));
    assert.equal(typeof link, "string", def.notificationType);
    assert.deepEqual(findPrivateData({ deepLink: link }), []);
  }
});
