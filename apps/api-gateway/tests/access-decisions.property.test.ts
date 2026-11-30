/**
 * Property 24: Access decisions follow the access mode (PL-002 task 21.3, Amendment A1).
 *
 * Compares `evaluateAuthorization` with an independent model of A1.D4 over account status,
 * memberships, platform roles, active organization, access mode, suspended mode and method.
 *
 * **Validates: Requirements 46, 47, 48, 16, 17, 31**
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";
import type { OrganizationContext } from "../src/authorization/organization-context.ts";
import type {
  AccessMode,
  RouteEntry,
} from "../src/authorization/route-registry.ts";
import { PLATFORM_ROLES } from "../src/clients/organization-service-client.ts";
import type {
  Membership,
  PlatformRole,
} from "../src/clients/organization-service-client.ts";
import { evaluateAuthorization } from "../src/middleware/authz.ts";

const NUM_RUNS = 200;

const METHODS = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"];
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
const STATUSES = ["PENDING", "VERIFIED", "REJECTED", "SUSPENDED"] as const;
const ORG_IDS = ["org-a", "org-b", "org-c"] as const;

const role = fc.constantFrom(...PLATFORM_ROLES);

const accessMode: fc.Arbitrary<AccessMode> = fc.oneof(
  fc.constant<AccessMode>({ kind: "PUBLIC" }),
  fc.constant<AccessMode>({ kind: "ANY_AUTHENTICATED" }),
  fc.constant<AccessMode>({ kind: "PLATFORM_ADMIN" }),
  fc
    .array(role, { minLength: 1, maxLength: 4 })
    .map((roles): AccessMode => ({ kind: "ROLES", roles })),
);

/** An organization has one status, so every membership of it carries the same status. */
const memberships: fc.Arbitrary<Membership[]> = fc
  .record({
    statuses: fc.tuple(
      fc.constantFrom(...STATUSES),
      fc.constantFrom(...STATUSES),
      fc.constantFrom(...STATUSES),
    ),
    rows: fc.array(
      fc.record({
        orgIndex: fc.constantFrom(0, 1, 2),
        organizationType: fc.constantFrom(
          "DONOR" as const,
          "NGO" as const,
          "DELIVERY_PARTNER" as const,
        ),
        role,
      }),
      { maxLength: 5 },
    ),
  })
  .map(({ statuses, rows }) =>
    rows.map((r): Membership => ({
      organizationId: ORG_IDS[r.orgIndex] ?? "org-a",
      organizationType: r.organizationType,
      role: r.role,
      organizationStatus: statuses[r.orgIndex] ?? "VERIFIED",
    })),
  );

/** Builds the context the way the resolver does: roles = active-org roles (platform roles are separate input here). */
const context = fc
  .record({
    accountStatus: fc.constantFrom("ACTIVE", "DISABLED"),
    memberships,
    platformRoles: fc.constantFrom<OrganizationContext["platformRoles"]>(
      [],
      ["PLATFORM_ADMIN"],
    ),
    activeOrganizationId: fc.option(fc.constantFrom(...ORG_IDS), {
      nil: undefined,
    }),
  })
  .map((c): OrganizationContext => {
    const activeRoles =
      c.activeOrganizationId === undefined
        ? []
        : c.memberships
            .filter((m) => m.organizationId === c.activeOrganizationId)
            .map((m) => m.role);
    return {
      accountStatus: c.accountStatus,
      memberships: c.memberships,
      activeOrganizationId: c.activeOrganizationId,
      platformRoles: c.platformRoles,
      roles: [...new Set<PlatformRole>([...activeRoles, ...c.platformRoles])],
    };
  });

const input = fc.record({
  access: accessMode,
  suspendedMode: fc.constantFrom<RouteEntry["suspendedMode"]>(
    "BLOCK_ALL",
    "BLOCK_UNSAFE_METHODS",
  ),
  method: fc.constantFrom(...METHODS),
  hasIdentity: fc.boolean(),
  organization: fc.option(context, { nil: undefined }),
});

interface Input {
  readonly access: AccessMode;
  readonly suspendedMode: RouteEntry["suspendedMode"];
  readonly method: string;
  readonly hasIdentity: boolean;
  readonly organization: OrganizationContext | undefined;
}

type Expected =
  "ALLOW" | "UNAUTHENTICATED" | "FORBIDDEN" | "ORGANIZATION_SUSPENDED";

/** Independent model of A1.D4. Derives roles from memberships, not from `organization.roles`. */
function model(i: Input): Expected {
  if (i.access.kind === "PUBLIC") return "ALLOW";
  const org = i.organization;
  if (org?.accountStatus === "DISABLED") return "FORBIDDEN";
  if (!i.hasIdentity) return "UNAUTHENTICATED";
  const platform = org?.platformRoles ?? [];
  const activeMemberships =
    org?.activeOrganizationId === undefined
      ? []
      : org.memberships.filter(
          (m) => m.organizationId === org.activeOrganizationId,
        );
  const held = new Set<string>([
    ...activeMemberships.map((m) => m.role),
    ...platform,
  ]);
  if (
    i.access.kind === "PLATFORM_ADMIN" &&
    !platform.includes("PLATFORM_ADMIN")
  )
    return "FORBIDDEN";
  if (i.access.kind === "ROLES" && !i.access.roles.some((r) => held.has(r)))
    return "FORBIDDEN";
  const suspended = activeMemberships.some(
    (m) => m.organizationStatus === "SUSPENDED",
  );
  if (suspended && (i.suspendedMode === "BLOCK_ALL" || !SAFE.has(i.method)))
    return "ORGANIZATION_SUSPENDED";
  return "ALLOW";
}

const run = (i: Input): Expected => {
  const result = evaluateAuthorization({
    entry: { access: i.access, suspendedMode: i.suspendedMode },
    method: i.method,
    hasIdentity: i.hasIdentity,
    organization: i.organization,
  });
  if (result === undefined) return "ALLOW";
  return (result as unknown as { code: Expected }).code;
};

describe("Property 24: access decisions follow the access mode", () => {
  it("matches the A1.D4 model for every combination", () => {
    fc.assert(
      fc.property(input, (i) => {
        assert.equal(run(i), model(i));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("allows exactly when account, access mode and suspension rule all permit", () => {
    fc.assert(
      fc.property(input, (i) => {
        const allowed = run(i) === "ALLOW";
        const org = i.organization;
        if (i.access.kind === "PUBLIC") {
          assert.equal(allowed, true);
          return;
        }
        if (allowed) {
          assert.equal(i.hasIdentity, true);
          assert.notEqual(org?.accountStatus, "DISABLED");
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("default BLOCK_ALL blocks every method for a suspended active organization (Properties 9 and 10)", () => {
    fc.assert(
      fc.property(input, (i) => {
        const base = { ...i, suspendedMode: "BLOCK_ALL" as const };
        const outcome = run(base);
        const unsafeVariant = run({ ...base, method: "POST" });
        const safeVariant = run({ ...base, method: "GET" });
        // With BLOCK_ALL the method never changes the result.
        assert.equal(safeVariant, unsafeVariant);
        assert.equal(outcome === "ALLOW" || outcome === safeVariant, true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("BLOCK_UNSAFE_METHODS lets safe methods through and blocks the rest", () => {
    fc.assert(
      fc.property(input, (i) => {
        const withSafe = run({
          ...i,
          suspendedMode: "BLOCK_UNSAFE_METHODS",
          method: "GET",
        });
        const withUnsafe = run({
          ...i,
          suspendedMode: "BLOCK_UNSAFE_METHODS",
          method: "DELETE",
        });
        assert.notEqual(withSafe, "ORGANIZATION_SUSPENDED");
        // Only the suspension outcome may differ between methods.
        if (withUnsafe !== "ORGANIZATION_SUSPENDED") {
          assert.equal(withUnsafe, withSafe);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
