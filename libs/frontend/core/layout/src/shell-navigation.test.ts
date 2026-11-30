// Validates: Requirements 7.2, 6.7
import { canAccessRoute } from "@pantryloop/frontend/core/permissions";
import {
  PLATFORM_ROLES,
  type Membership,
  type RequestContext,
} from "@pantryloop/frontend/shared/models";
import { assertProperty, fc } from "@pantryloop/frontend-test-tools/property";
import { describe, expect, test } from "vitest";
import type { FeatureRouteConfig } from "./feature-route-config.ts";
import { buildNavigation } from "./shell-navigation.ts";

const loadChildren = (): Promise<never[]> => Promise.resolve([]);

const config = (over: Partial<FeatureRouteConfig>): FeatureRouteConfig => ({
  path: "donor",
  titleKey: "donor.title",
  navLabelKey: "donor.nav",
  iconToken: "donations",
  order: 1,
  loadChildren,
  ...over,
});

const membership = (over: Partial<Membership> = {}): Membership => ({
  organizationId: "org-1",
  organizationType: "DONOR",
  role: "DONOR_ADMIN",
  organizationStatus: "VERIFIED",
  ...over,
});

describe("buildNavigation", () => {
  test("shows nothing without a context", () => {
    expect(buildNavigation([config({})], null)).toEqual([]);
  });

  test("keeps registration order and drops denied and hidden entries", () => {
    const home = config({ path: "home", roles: [] });
    const donor = config({ path: "donor", roles: ["DONOR_ADMIN"] });
    const ngo = config({ path: "ngo", roles: ["NGO_ADMIN"] });
    const hidden = config({ path: "hidden", showInNavigation: false });
    const context: RequestContext = {
      userId: "u1",
      memberships: [membership()],
      activeOrganizationId: "org-1",
    };
    expect(
      buildNavigation([home, donor, ngo, hidden], context).map((c) => c.path),
    ).toEqual(["home", "donor"]);
  });

  test("hides entries that need a verified active organization when it is suspended", () => {
    const needsOrg = config({
      path: "donor",
      requiresActiveOrganization: true,
    });
    const context: RequestContext = {
      userId: "u1",
      memberships: [membership({ organizationStatus: "SUSPENDED" })],
      activeOrganizationId: "org-1",
    };
    expect(buildNavigation([needsOrg], context)).toEqual([]);
  });

  test("property: result is an ordered subset that the permission predicate allows", () => {
    const statuses = ["PENDING", "VERIFIED", "REJECTED", "SUSPENDED"] as const;
    const membershipArb = fc.record({
      organizationId: fc.constantFrom("a", "b", "c"),
      organizationType: fc.constantFrom("DONOR", "NGO", "DELIVERY_PARTNER"),
      role: fc.constantFrom(...PLATFORM_ROLES),
      organizationStatus: fc.constantFrom(...statuses),
    });
    const contextArb = fc.record(
      {
        userId: fc.constant("u"),
        memberships: fc.array(membershipArb, { maxLength: 4 }),
        activeOrganizationId: fc.constantFrom("a", "b", "c", "x"),
      },
      { requiredKeys: ["userId", "memberships"] },
    );
    const configsArb = fc.array(
      fc.record(
        {
          roles: fc.array(fc.constantFrom(...PLATFORM_ROLES), { maxLength: 3 }),
          requiresActiveOrganization: fc.boolean(),
          requiredOrganizationStatus: fc.constantFrom(...statuses),
          showInNavigation: fc.boolean(),
        },
        { requiredKeys: [] },
      ),
      { maxLength: 6 },
    );
    assertProperty(
      fc.property(configsArb, fc.option(contextArb), (parts, context) => {
        const configs = parts.map((part, i) =>
          config({ ...part, path: `p${i}`, order: i }),
        );
        const result = buildNavigation(configs, context);
        const expected = configs.filter(
          (c) =>
            context !== null &&
            c.showInNavigation !== false &&
            canAccessRoute(context, c),
        );
        expect(result).toEqual(expected);
      }),
    );
  });
});
