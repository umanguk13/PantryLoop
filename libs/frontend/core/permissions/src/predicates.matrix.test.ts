/**
 * Exhaustive matrix for hasRole, canAccessRoute and isOrganizationActive (Requirement 6.7).
 * Expected values come from an oracle written as a literal rule table, not from calling predicates.ts.
 */
import { describe, expect, test } from "vitest";
import {
  PLATFORM_ROLES,
  type Membership,
  type PlatformRole,
  type RequestContext,
} from "@pantryloop/frontend/shared/models";
import {
  canAccessRoute,
  hasRole,
  isOrganizationActive,
  type RouteAccessRequirement,
} from "./index.ts";

type Status = Membership["organizationStatus"];

const ROLES: readonly PlatformRole[] = [
  "PLATFORM_ADMIN",
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
];
const STATUSES: readonly Status[] = [
  "PENDING",
  "VERIFIED",
  "REJECTED",
  "SUSPENDED",
];

/** Which membership the context's activeOrganizationId points at. */
type ActiveMode = "none" | "own" | "other" | "missing";
const MODES: readonly ActiveMode[] = ["none", "own", "other", "missing"];

interface Scenario {
  readonly own: { readonly role: PlatformRole; readonly status: Status };
  /** Second membership of another organization. Absent means single membership. */
  readonly other?: { readonly role: PlatformRole; readonly status: Status };
  readonly mode: ActiveMode;
}

const mem = (
  organizationId: string,
  role: PlatformRole,
  status: Status,
): Membership => ({
  organizationId,
  organizationType: "NGO",
  role,
  organizationStatus: status,
});

function build(s: Scenario): RequestContext {
  const memberships = [mem("org-own", s.own.role, s.own.status)];
  if (s.other) memberships.push(mem("org-other", s.other.role, s.other.status));
  const active = {
    none: undefined,
    own: "org-own",
    other: "org-other",
    missing: "org-gone",
  }[s.mode];
  return {
    userId: "u1",
    memberships,
    ...(active === undefined ? {} : { activeOrganizationId: active }),
  };
}

// ---- Oracle ----------------------------------------------------------------------------------------
type Pair = { role: PlatformRole; status: Status };

/** Memberships that count for role checks. */
function counted(s: Scenario): Pair[] {
  const all = s.other ? [s.own, s.other] : [s.own];
  switch (s.mode) {
    case "none":
      return [...all];
    case "own":
      return [s.own];
    case "other":
      return s.other ? [s.other] : [];
    case "missing":
      return [];
  }
}
/** Status of the active organization, or null when there is none. */
function activeStatus(s: Scenario): Status | null {
  if (s.mode === "own") return s.own.status;
  if (s.mode === "other") return s.other ? s.other.status : null;
  return null;
}
const oracleHasRole = (s: Scenario, role: PlatformRole): boolean =>
  counted(s).some((p) => p.role === role);
const oracleActive = (s: Scenario, required: Status): boolean =>
  activeStatus(s) === required;
function oracleRoute(s: Scenario, req: RouteAccessRequirement): boolean {
  const needStatus =
    req.requiredOrganizationStatus ??
    (req.requiresActiveOrganization ? "VERIFIED" : null);
  return counted(s).some((p) => {
    const roleOk =
      !req.roles || req.roles.length === 0 || req.roles.includes(p.role);
    // a status requirement needs an active organization; counted() under an active org holds only its membership
    const statusOk =
      needStatus === null || (s.mode !== "none" && p.status === needStatus);
    return roleOk && statusOk;
  });
}

// ---- Scenario generation ---------------------------------------------------------------------------
const scenarios: Scenario[] = [];
for (const role of ROLES) {
  for (const status of STATUSES) {
    for (const mode of MODES) {
      scenarios.push({ own: { role, status }, mode });
      // multi-membership: the other membership differs in both role and status
      const otherRole = ROLES[
        (ROLES.indexOf(role) + 1) % ROLES.length
      ] as PlatformRole;
      const otherStatus = STATUSES[
        (STATUSES.indexOf(status) + 1) % STATUSES.length
      ] as Status;
      scenarios.push({
        own: { role, status },
        other: { role: otherRole, status: otherStatus },
        mode,
      });
    }
  }
}
const label = (s: Scenario): string =>
  `${s.own.role}/${s.own.status}${s.other ? ` + ${s.other.role}/${s.other.status}` : ""} active=${s.mode}`;

function requirementsFor(s: Scenario): RouteAccessRequirement[] {
  const roleSets: (readonly PlatformRole[] | undefined)[] = [
    undefined,
    [],
    [s.own.role],
    s.other ? [s.other.role] : [s.own.role],
    [s.own.role, s.other?.role ?? s.own.role],
    ROLES.filter((r) => r !== s.own.role && r !== s.other?.role),
  ];
  const statusReqs: Partial<RouteAccessRequirement>[] = [
    {},
    { requiresActiveOrganization: true },
    { requiresActiveOrganization: false },
    ...STATUSES.map((st) => ({ requiredOrganizationStatus: st })),
    {
      requiresActiveOrganization: true,
      requiredOrganizationStatus: "SUSPENDED",
    },
  ];
  return roleSets.flatMap((roles) =>
    statusReqs.map((sr) => ({ ...(roles ? { roles } : {}), ...sr })),
  );
}

describe("predicates matrix", () => {
  test("test constants mirror the shared models", () => {
    expect([...ROLES].sort()).toEqual([...PLATFORM_ROLES].sort());
  });

  test("scenario count covers 7 roles x 4 statuses x 4 modes x single/multi", () => {
    expect(scenarios).toHaveLength(7 * 4 * 4 * 2);
  });

  describe.each(scenarios.map((s) => [label(s), s] as const))(
    "%s",
    (_name, s) => {
      const c = build(s);
      test("hasRole for every role, single and array form", () => {
        for (const role of ROLES) {
          expect(hasRole(c, role)).toBe(oracleHasRole(s, role));
          expect(hasRole(c, [role])).toBe(oracleHasRole(s, role));
        }
        expect(hasRole(c, [])).toBe(false);
        expect(hasRole(c, ROLES)).toBe(counted(s).length > 0);
      });
      test("isOrganizationActive for every required status, and default", () => {
        for (const st of STATUSES)
          expect(isOrganizationActive(c, st)).toBe(oracleActive(s, st));
        expect(isOrganizationActive(c)).toBe(oracleActive(s, "VERIFIED"));
      });
      test("canAccessRoute for role x status requirement combinations", () => {
        for (const req of requirementsFor(s)) {
          expect(canAccessRoute(c, req), JSON.stringify(req)).toBe(
            oracleRoute(s, req),
          );
        }
        expect(canAccessRoute(c)).toBe(oracleRoute(s, {}));
      });
    },
  );

  describe("null, undefined and empty contexts", () => {
    const reqs: RouteAccessRequirement[] = [
      {},
      { roles: [] },
      { roles: ["NGO_ADMIN"] },
      { requiresActiveOrganization: true },
      { requiredOrganizationStatus: "SUSPENDED" },
    ];
    test.each([null, undefined])("%s context denies every predicate", (nil) => {
      for (const role of ROLES) {
        expect(hasRole(nil, role)).toBe(false);
        expect(hasRole(nil, [role])).toBe(false);
      }
      for (const st of STATUSES)
        expect(isOrganizationActive(nil, st)).toBe(false);
      expect(isOrganizationActive(nil)).toBe(false);
      for (const req of reqs) expect(canAccessRoute(nil, req)).toBe(false);
      expect(canAccessRoute(nil)).toBe(false);
    });
    test.each([undefined, "org-x"])(
      "context with no memberships (active=%s) permits only unscoped self-service",
      (active) => {
        const c: RequestContext = {
          userId: "u1",
          memberships: [],
          ...(active === undefined ? {} : { activeOrganizationId: active }),
        };
        for (const role of ROLES) expect(hasRole(c, role)).toBe(false);
        for (const st of STATUSES)
          expect(isOrganizationActive(c, st)).toBe(false);
        const expected =
          active === undefined
            ? [true, true, false, false, false]
            : [false, false, false, false, false];
        reqs.forEach((req, index) =>
          expect(canAccessRoute(c, req)).toBe(expected[index]),
        );
        expect(canAccessRoute(c)).toBe(active === undefined);
      },
    );
  });
});
