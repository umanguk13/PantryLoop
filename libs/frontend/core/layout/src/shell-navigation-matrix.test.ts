// Validates: Requirements 10.2, 6.4
// Shell navigation filtering across every role and organization status, rendered through the real
// Shell with registered feature configs. The expected links are written out by hand from the access
// rules of each config, not computed with `canAccessRoute`, so a change in the predicate is noticed.
import "./test-setup.ts";
import { TestBed } from "@angular/core/testing";
import type {
  PlatformRole,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { initAngularTestEnvironment } from "./test-setup.ts";
import type { FeatureRouteConfig } from "./feature-route-config.ts";
import {
  ALL_ROLES,
  ALL_STATUSES,
  contextOf,
  feature,
  featureCatalog,
  member,
  navLabels,
  setupShell,
  settle,
  type OrganizationStatus,
} from "./shell-test-harness.ts";

const FEATURES: readonly FeatureRouteConfig[] = [
  feature("donor", 10, { roles: ["DONOR_ADMIN", "DONOR_STAFF"] }),
  feature("ngo", 20, {
    roles: ["NGO_ADMIN", "NGO_STAFF"],
    requiresActiveOrganization: true,
  }),
  feature("delivery", 30, {
    roles: ["DELIVERY_ADMIN", "DELIVERY_OPERATOR"],
    requiredOrganizationStatus: "VERIFIED",
  }),
  feature("admin", 40, { roles: ["PLATFORM_ADMIN"] }),
  feature("onboarding", 50, { requiredOrganizationStatus: "PENDING" }),
  feature("about", 60),
  feature("hidden", 70, { showInNavigation: false }),
];

const CATALOGS: Readonly<Record<string, string>> = Object.fromEntries(
  ["donor", "ngo", "delivery", "admin", "onboarding", "about", "hidden"].map(
    (scope) => {
      const label = scope.charAt(0).toUpperCase() + scope.slice(1);
      return [`${scope}/en`, featureCatalog(`${label} home`, label)];
    },
  ),
);

const DONOR_ROLES: readonly PlatformRole[] = ["DONOR_ADMIN", "DONOR_STAFF"];
const NGO_ROLES: readonly PlatformRole[] = ["NGO_ADMIN", "NGO_STAFF"];
const DELIVERY_ROLES: readonly PlatformRole[] = [
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
];

/** Hand-written expectation, in navigation order. */
function expected(role: PlatformRole, status: OrganizationStatus): string[] {
  const out: string[] = [];
  if (DONOR_ROLES.includes(role)) out.push("Donor");
  if (NGO_ROLES.includes(role) && status === "VERIFIED") out.push("Ngo");
  if (DELIVERY_ROLES.includes(role) && status === "VERIFIED")
    out.push("Delivery");
  if (role === "PLATFORM_ADMIN") out.push("Admin");
  if (status === "PENDING") out.push("Onboarding");
  out.push("About");
  return out;
}

const withStatus = (
  role: PlatformRole,
  status: OrganizationStatus,
): RequestContext => contextOf(member({ role, organizationStatus: status }));

describe("Shell navigation across roles and organization statuses (Requirement 10.2)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  test.each(ALL_ROLES)(
    "role %s sees exactly the allowed links for each organization status",
    async (role) => {
      const s = await setupShell({
        features: FEATURES,
        catalogs: CATALOGS,
        context: withStatus(role, "VERIFIED"),
      });
      for (const status of ALL_STATUSES) {
        s.context.next(withStatus(role, status));
        await settle(s.fixture);
        expect(navLabels(s.root), `${role} / ${status}`).toEqual(
          expected(role, status),
        );
      }
    },
  );

  test("a hidden config never appears, and links point at the registered paths", async () => {
    const s = await setupShell({
      features: FEATURES,
      catalogs: CATALOGS,
      context: withStatus("PLATFORM_ADMIN", "PENDING"),
    });
    const hrefs = Array.from(s.root.querySelectorAll("nav a")).map((a) =>
      a.getAttribute("href"),
    );
    expect(hrefs).toEqual(["/admin", "/onboarding", "/about"]);
    expect(s.root.querySelector('[data-icon="hidden"]')).toBeNull();
  });

  test("the active membership decides, not every membership", async () => {
    const donor = member({ organizationId: "d", role: "DONOR_ADMIN" });
    const admin = member({ organizationId: "p", role: "PLATFORM_ADMIN" });
    const s = await setupShell({
      features: FEATURES,
      catalogs: CATALOGS,
      context: { ...contextOf(donor, admin), activeOrganizationId: "d" },
    });
    expect(navLabels(s.root)).toEqual(["Donor", "About"]);

    s.context.next({ ...contextOf(donor, admin), activeOrganizationId: "p" });
    await settle(s.fixture);
    expect(navLabels(s.root)).toEqual(["Admin", "About"]);

    // An active organization that is not among the memberships fails closed: nothing is shown.
    s.context.next({
      ...contextOf(donor, admin),
      activeOrganizationId: "unknown",
    });
    await settle(s.fixture);
    expect(navLabels(s.root)).toEqual([]);
  });

  test("without an active organization, roles still count and status-bound links stay hidden", async () => {
    const s = await setupShell({
      features: FEATURES,
      catalogs: CATALOGS,
      context: {
        userId: "user-1",
        memberships: [member({ role: "NGO_ADMIN" })],
      },
    });
    // `ngo` needs a verified active organization and `onboarding` a pending one: both fail closed.
    expect(navLabels(s.root)).toEqual(["About"]);

    s.context.next({
      userId: "user-1",
      memberships: [member({ role: "DONOR_STAFF" })],
    });
    await settle(s.fixture);
    expect(navLabels(s.root)).toEqual(["Donor", "About"]);
  });

  test("a session without memberships fails closed like no session", async () => {
    const s = await setupShell({
      features: FEATURES,
      catalogs: CATALOGS,
      context: { userId: "user-1", memberships: [] },
    });
    expect(navLabels(s.root)).toEqual([]);
    s.context.next(null);
    await settle(s.fixture);
    expect(navLabels(s.root)).toEqual([]);
    expect(s.root.querySelectorAll("nav li")).toHaveLength(0);
  });
});
