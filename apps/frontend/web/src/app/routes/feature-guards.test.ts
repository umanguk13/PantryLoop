// Validates: Requirements 6.7, 17.7
import {
  activeOrganizationGuard,
  authGuard,
  organizationStatusGuard,
} from "@pantryloop/frontend/core/auth";
import type { FeatureRouteConfig } from "@pantryloop/frontend/core/layout";
import { canAccessRoute } from "@pantryloop/frontend/core/permissions";
import { describe, expect, test } from "vitest";
import { APP_FEATURE_ROUTES } from "./feature-registry.ts";
import { canMatchFor } from "./feature-guards.ts";

const base: FeatureRouteConfig = {
  path: "area",
  titleKey: "area.title",
  navLabelKey: "area.nav",
  iconToken: "box",
  order: 1,
  loadChildren: () => [],
};

describe("canMatchFor", () => {
  test("every feature gets authGuard first", () => {
    expect(canMatchFor(base)).toEqual([authGuard]);
  });

  test("roles add a role guard", () => {
    const guards = canMatchFor({ ...base, roles: ["NGO_ADMIN"] });
    expect(guards).toHaveLength(2);
    expect(guards[0]).toBe(authGuard);
    expect(guards[1]).not.toBe(authGuard);
  });

  test("a required organization status adds organizationStatusGuard, not the active-organization guard", () => {
    const guards = canMatchFor({
      ...base,
      requiresActiveOrganization: true,
      requiredOrganizationStatus: "VERIFIED",
    });
    expect(guards).toEqual([authGuard, organizationStatusGuard]);
  });

  test("an active organization without a status adds activeOrganizationGuard", () => {
    expect(canMatchFor({ ...base, requiresActiveOrganization: true })).toEqual([
      authGuard,
      activeOrganizationGuard,
    ]);
  });
});

test("organization self-service is authenticated without a pre-existing verified membership", () => {
  const organization = APP_FEATURE_ROUTES.find(
    (route) => route.path === "organizations",
  );
  if (organization === undefined)
    throw new Error("Missing organization business feature");
  expect(canMatchFor(organization)).toEqual([authGuard]);
  expect(
    canAccessRoute({ userId: "new-user", memberships: [] }, organization),
  ).toBe(true);
  expect(canAccessRoute(null, organization)).toBe(false);
});

test("marketplace is restricted to verified NGO memberships and reservations to verified donor or NGO memberships", () => {
  const aiAssistance = APP_FEATURE_ROUTES.find(
    (route) => route.path === "ai-assistance",
  );
  const marketplace = APP_FEATURE_ROUTES.find(
    (route) => route.path === "marketplace",
  );
  const reservations = APP_FEATURE_ROUTES.find(
    (route) => route.path === "reservations",
  );
  if (
    aiAssistance === undefined ||
    marketplace === undefined ||
    reservations === undefined
  )
    throw new Error("Missing AI assistance, marketplace or reservation route");
  expect(aiAssistance.roles).toEqual(["DONOR_ADMIN", "DONOR_STAFF"]);
  expect(aiAssistance.requiredOrganizationStatus).toBe("VERIFIED");
  const marketplaceGuards = canMatchFor(marketplace);
  expect(marketplaceGuards).toHaveLength(3);
  expect(marketplaceGuards[0]).toBe(authGuard);
  expect(marketplaceGuards[2]).toBe(organizationStatusGuard);
  expect(
    canAccessRoute(
      {
        userId: "ngo-user",
        activeOrganizationId: "ngo",
        memberships: [
          {
            organizationId: "ngo",
            organizationType: "NGO",
            organizationStatus: "VERIFIED",
            role: "NGO_ADMIN",
          },
        ],
      },
      marketplace,
    ),
  ).toBe(true);
  expect(
    canAccessRoute(
      {
        userId: "donor-user",
        activeOrganizationId: "donor",
        memberships: [
          {
            organizationId: "donor",
            organizationType: "DONOR",
            organizationStatus: "VERIFIED",
            role: "DONOR_ADMIN",
          },
        ],
      },
      marketplace,
    ),
  ).toBe(false);
  expect(reservations.roles).toEqual([
    "DONOR_ADMIN",
    "DONOR_STAFF",
    "NGO_ADMIN",
    "NGO_STAFF",
  ]);
  expect(reservations.requiredOrganizationStatus).toBe("VERIFIED");
});
