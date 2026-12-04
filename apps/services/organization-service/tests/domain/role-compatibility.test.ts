import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADMIN_ROLES,
  ORGANIZATION_TYPES,
  ROLES_BY_ORGANIZATION_TYPE,
  isAdminRole,
  isRoleCompatible,
  wouldLoseLastAdmin,
} from "../../src/modules/organization/domain/role-compatibility.ts";
import type {
  MembershipView,
  OrganizationRole,
} from "../../src/modules/organization/domain/role-compatibility.ts";

const ALL_ROLES: OrganizationRole[] = [
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
];

test("role x type: compatible exactly for the FR-040 table", () => {
  const expected: Record<string, string[]> = {
    DONOR: ["DONOR_ADMIN", "DONOR_STAFF"],
    NGO: ["NGO_ADMIN", "NGO_STAFF"],
    DELIVERY_PARTNER: ["DELIVERY_ADMIN", "DELIVERY_OPERATOR"],
  };
  for (const type of ORGANIZATION_TYPES) {
    for (const role of ALL_ROLES) {
      assert.equal(
        isRoleCompatible(role, type),
        expected[type]!.includes(role),
        `${role} on ${type}`,
      );
    }
  }
});

test("role x type: PLATFORM_ADMIN, unknown role and unknown type are incompatible", () => {
  for (const type of ORGANIZATION_TYPES) {
    assert.equal(isRoleCompatible("PLATFORM_ADMIN", type), false);
    assert.equal(isRoleCompatible("", type), false);
  }
  assert.equal(isRoleCompatible("DONOR_ADMIN", "UNKNOWN"), false);
  assert.equal(isRoleCompatible("DONOR_ADMIN", "toString"), false);
  assert.equal(isRoleCompatible("DONOR_ADMIN", "__proto__"), false);
});

test("role table is frozen and admin roles are exactly the three admins", () => {
  assert.ok(Object.isFrozen(ROLES_BY_ORGANIZATION_TYPE));
  assert.deepEqual([...ADMIN_ROLES].sort(), [
    "DELIVERY_ADMIN",
    "DONOR_ADMIN",
    "NGO_ADMIN",
  ]);
  for (const role of ALL_ROLES)
    assert.equal(isAdminRole(role), ADMIN_ROLES.includes(role));
  assert.equal(isAdminRole("PLATFORM_ADMIN"), false);
});

// ---- last admin (FR-053) ----
const m = (id: string, role: string, status = "ACTIVE"): MembershipView => ({
  membershipId: id,
  role,
  status,
});

test("last admin: sole admin cannot be demoted, removed or leave", () => {
  const members = [
    m("a", "NGO_ADMIN"),
    m("s1", "NGO_STAFF"),
    m("s2", "NGO_STAFF"),
  ];
  assert.equal(
    wouldLoseLastAdmin(members, {
      kind: "CHANGE_ROLE",
      membershipId: "a",
      newRole: "NGO_STAFF",
    }),
    true,
  );
  assert.equal(
    wouldLoseLastAdmin(members, { kind: "REMOVE", membershipId: "a" }),
    true,
  );
  assert.equal(
    wouldLoseLastAdmin(members, { kind: "LEAVE", membershipId: "a" }),
    true,
  );
});

test("last admin: sole admin may keep an admin role", () => {
  const members = [m("a", "NGO_ADMIN")];
  assert.equal(
    wouldLoseLastAdmin(members, {
      kind: "CHANGE_ROLE",
      membershipId: "a",
      newRole: "NGO_ADMIN",
    }),
    false,
  );
});

test("last admin: with two active admins either may be demoted, removed or leave", () => {
  const members = [
    m("a", "DONOR_ADMIN"),
    m("b", "DONOR_ADMIN"),
    m("s", "DONOR_STAFF"),
  ];
  for (const id of ["a", "b"]) {
    assert.equal(
      wouldLoseLastAdmin(members, {
        kind: "CHANGE_ROLE",
        membershipId: id,
        newRole: "DONOR_STAFF",
      }),
      false,
    );
    assert.equal(
      wouldLoseLastAdmin(members, { kind: "REMOVE", membershipId: id }),
      false,
    );
    assert.equal(
      wouldLoseLastAdmin(members, { kind: "LEAVE", membershipId: id }),
      false,
    );
  }
});

test("last admin: a removed second admin does not count", () => {
  const members = [
    m("a", "DELIVERY_ADMIN"),
    m("b", "DELIVERY_ADMIN", "REMOVED"),
  ];
  assert.equal(
    wouldLoseLastAdmin(members, { kind: "REMOVE", membershipId: "a" }),
    true,
  );
});

test("last admin: changes to non-admin members are always allowed", () => {
  const members = [m("a", "NGO_ADMIN")];
  for (let n = 1; n <= 20; n += 1) members.push(m(`s${n}`, "NGO_STAFF"));
  for (let n = 1; n <= 20; n += 1) {
    assert.equal(
      wouldLoseLastAdmin(members, { kind: "REMOVE", membershipId: `s${n}` }),
      false,
    );
    assert.equal(
      wouldLoseLastAdmin(members, { kind: "LEAVE", membershipId: `s${n}` }),
      false,
    );
    assert.equal(
      wouldLoseLastAdmin(members, {
        kind: "CHANGE_ROLE",
        membershipId: `s${n}`,
        newRole: "NGO_ADMIN",
      }),
      false,
    );
  }
});

test("last admin: unknown or removed target membership cannot lose an admin", () => {
  const members = [m("a", "NGO_ADMIN"), m("r", "NGO_ADMIN", "REMOVED")];
  assert.equal(
    wouldLoseLastAdmin(members, { kind: "REMOVE", membershipId: "missing" }),
    false,
  );
  assert.equal(
    wouldLoseLastAdmin(members, { kind: "REMOVE", membershipId: "r" }),
    false,
  );
});

test("last admin: no members at all", () => {
  assert.equal(
    wouldLoseLastAdmin([], { kind: "REMOVE", membershipId: "a" }),
    false,
  );
});
