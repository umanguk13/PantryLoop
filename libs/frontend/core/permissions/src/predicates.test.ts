import fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  PLATFORM_ROLES,
  type Membership,
  type RequestContext,
} from "@pantryloop/frontend/shared/models";
import { canAccessRoute, hasRole, isOrganizationActive } from "./index.ts";

const m = (
  organizationId: string,
  role: Membership["role"],
  organizationStatus: Membership["organizationStatus"],
): Membership => ({
  organizationId,
  organizationType: "NGO",
  role,
  organizationStatus,
});
const ctx = (
  memberships: Membership[],
  activeOrganizationId?: string,
): RequestContext => ({
  userId: "u1",
  memberships,
  ...(activeOrganizationId === undefined ? {} : { activeOrganizationId }),
});

describe("permissions predicates", () => {
  test("authoritative platform roles work without a tenant but never bypass required organization status", () => {
    const admin: RequestContext = {
      userId: "synthetic-platform-admin",
      memberships: [],
      platformRoles: ["PLATFORM_ADMIN"],
    };
    expect(hasRole(admin, "PLATFORM_ADMIN")).toBe(true);
    expect(canAccessRoute(admin, { roles: ["PLATFORM_ADMIN"] })).toBe(true);
    expect(canAccessRoute(admin, { roles: ["NGO_ADMIN"] })).toBe(false);
    expect(
      canAccessRoute(admin, {
        roles: ["PLATFORM_ADMIN"],
        requiresActiveOrganization: true,
      }),
    ).toBe(false);
    expect(hasRole({ ...admin, platformRoles: [] }, "PLATFORM_ADMIN")).toBe(
      false,
    );
  });
  test("a new authenticated account can reach self-service but not tenant or role routes", () => {
    const newcomer = ctx([]);
    expect(canAccessRoute(newcomer)).toBe(true);
    expect(canAccessRoute(newcomer, { roles: ["NGO_ADMIN"] })).toBe(false);
    expect(canAccessRoute(newcomer, { requiresActiveOrganization: true })).toBe(
      false,
    );
    expect(hasRole(newcomer, "PLATFORM_ADMIN")).toBe(false);
  });
  test("missing context denies everything", () => {
    expect(hasRole(null, "NGO_ADMIN")).toBe(false);
    expect(isOrganizationActive(undefined)).toBe(false);
    expect(canAccessRoute(null, {})).toBe(false);
  });
  test("hasRole uses the active membership only", () => {
    const c = ctx(
      [m("a", "NGO_ADMIN", "VERIFIED"), m("b", "NGO_STAFF", "VERIFIED")],
      "b",
    );
    expect(hasRole(c, "NGO_STAFF")).toBe(true);
    expect(hasRole(c, "NGO_ADMIN")).toBe(false);
    expect(hasRole(c, [])).toBe(false);
  });
  test("unknown active organization fails closed", () => {
    expect(
      hasRole(ctx([m("a", "NGO_ADMIN", "VERIFIED")], "zzz"), "NGO_ADMIN"),
    ).toBe(false);
  });
  test("without active organization any membership role counts, status checks fail", () => {
    const c = ctx([m("a", "NGO_ADMIN", "VERIFIED")]);
    expect(hasRole(c, "NGO_ADMIN")).toBe(true);
    expect(isOrganizationActive(c)).toBe(false);
    expect(canAccessRoute(c, { requiresActiveOrganization: true })).toBe(false);
    expect(canAccessRoute(c, { roles: ["NGO_ADMIN"] })).toBe(true);
  });
  test("suspended or pending organizations are not active", () => {
    expect(
      isOrganizationActive(ctx([m("a", "NGO_ADMIN", "SUSPENDED")], "a")),
    ).toBe(false);
    expect(
      isOrganizationActive(ctx([m("a", "NGO_ADMIN", "PENDING")], "a")),
    ).toBe(false);
    expect(
      isOrganizationActive(
        ctx([m("a", "NGO_ADMIN", "SUSPENDED")], "a"),
        "SUSPENDED",
      ),
    ).toBe(true);
  });
  test("canAccessRoute combines role and status on the same membership", () => {
    const c = ctx([m("a", "NGO_ADMIN", "SUSPENDED")], "a");
    expect(canAccessRoute(c, { roles: ["NGO_ADMIN"] })).toBe(true);
    expect(
      canAccessRoute(c, {
        roles: ["NGO_ADMIN"],
        requiresActiveOrganization: true,
      }),
    ).toBe(false);
    expect(canAccessRoute(c, { requiredOrganizationStatus: "SUSPENDED" })).toBe(
      true,
    );
    expect(canAccessRoute(c, { roles: ["DONOR_ADMIN"] })).toBe(false);
  });

  const membershipArb = fc.record({
    organizationId: fc.constantFrom("a", "b", "c"),
    organizationType: fc.constant("NGO" as const),
    role: fc.constantFrom(...PLATFORM_ROLES),
    organizationStatus: fc.constantFrom(
      "PENDING",
      "VERIFIED",
      "REJECTED",
      "SUSPENDED" as const,
    ),
  });
  const reqArb = fc.record(
    {
      roles: fc.array(fc.constantFrom(...PLATFORM_ROLES), { maxLength: 3 }),
      requiresActiveOrganization: fc.boolean(),
      requiredOrganizationStatus: fc.constantFrom(
        "PENDING",
        "VERIFIED",
        "REJECTED",
        "SUSPENDED" as const,
      ),
    },
    { requiredKeys: [] },
  );

  test("property: removing memberships never grants access", () => {
    fc.assert(
      fc.property(
        fc.array(membershipArb, { maxLength: 6 }),
        fc.option(fc.constantFrom("a", "b", "c"), { nil: undefined }),
        reqArb,
        fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
        (all, active, req, keep) => {
          const full = ctx(all, active);
          const reduced = ctx(
            all.filter((_, i) => keep[i] === true),
            active,
          );
          if (canAccessRoute(reduced, req))
            expect(canAccessRoute(full, req)).toBe(true);
          for (const r of PLATFORM_ROLES)
            if (hasRole(reduced, r)) expect(hasRole(full, r)).toBe(true);
        },
      ),
    );
  });
});
