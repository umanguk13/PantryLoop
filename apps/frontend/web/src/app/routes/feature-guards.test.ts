// Validates: Requirements 6.7, 17.7
import {
  activeOrganizationGuard,
  authGuard,
  organizationStatusGuard,
} from "@pantryloop/frontend/core/auth";
import type { FeatureRouteConfig } from "@pantryloop/frontend/core/layout";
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

test("no feature is registered in PL-001, so the home page lists no modules", () => {
  expect(APP_FEATURE_ROUTES).toEqual([]);
});
