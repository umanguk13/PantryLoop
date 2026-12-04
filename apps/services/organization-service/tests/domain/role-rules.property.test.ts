import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  ADMIN_ROLES,
  ORGANIZATION_TYPES,
  ROLES_BY_ORGANIZATION_TYPE,
  isAdminRole,
  isRoleCompatible,
  wouldLoseLastAdmin,
} from "../../src/modules/organization/domain/role-compatibility.ts";
import type {
  MembershipChange,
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

// FR-040 table, written independently of the implementation.
const TABLE: Record<string, string[]> = {
  DONOR: ["DONOR_ADMIN", "DONOR_STAFF"],
  NGO: ["NGO_ADMIN", "NGO_STAFF"],
  DELIVERY_PARTNER: ["DELIVERY_ADMIN", "DELIVERY_OPERATOR"],
};

const typeArb = fc.constantFrom(...ORGANIZATION_TYPES);
const roleArb = fc.constantFrom<string>(...ALL_ROLES, "PLATFORM_ADMIN");
const anyStringArb = fc.oneof(
  roleArb,
  fc.string(),
  fc.constantFrom("__proto__", "constructor", "toString", ""),
);

/**
 * Feature: pl-003, Property 4: Role compatibility is exactly the declared table
 * **Validates: Requirements FR-040, FR-041, FR-043**
 */
test("Property 4: isRoleCompatible(role, type) holds iff the pair is in the FR-040 table", () => {
  fc.assert(
    fc.property(typeArb, roleArb, (type, role) => {
      assert.equal(isRoleCompatible(role, type), TABLE[type]!.includes(role));
    }),
    { numRuns: 200 },
  );
});

test("Property 4: PLATFORM_ADMIN and unknown values are never compatible with any type", () => {
  fc.assert(
    fc.property(anyStringArb, anyStringArb, (role, type) => {
      const expected =
        Object.hasOwn(TABLE, type) && TABLE[type]!.includes(role);
      assert.equal(isRoleCompatible(role, type), expected);
      if (role === "PLATFORM_ADMIN")
        assert.equal(isRoleCompatible(role, type), false);
    }),
    { numRuns: 300 },
  );
});

test("Property 4: exported table matches FR-040 exactly (each type has exactly two roles)", () => {
  for (const type of ORGANIZATION_TYPES) {
    assert.deepEqual([...ROLES_BY_ORGANIZATION_TYPE[type]], TABLE[type]);
  }
  assert.deepEqual([...ORGANIZATION_TYPES].sort(), Object.keys(TABLE).sort());
});

// ---- Property 5 (pure-model part): last-admin protection ----

const roleForMember = fc.constantFrom<string>(...ALL_ROLES);
const statusArb = fc.constantFrom("ACTIVE", "REMOVED");

const membersArb = fc
  .array(fc.record({ role: roleForMember, status: statusArb }), {
    minLength: 1,
    maxLength: 8,
  })
  .map((rows): MembershipView[] =>
    rows.map((r, i) => ({ membershipId: `m${i}`, ...r })),
  );

function changeArb(members: MembershipView[]): fc.Arbitrary<MembershipChange> {
  const id = fc.constantFrom(...members.map((m) => m.membershipId));
  return fc.oneof(
    id.map((membershipId): MembershipChange => ({
      kind: "REMOVE",
      membershipId,
    })),
    id.map((membershipId): MembershipChange => ({
      kind: "LEAVE",
      membershipId,
    })),
    fc
      .tuple(id, roleForMember)
      .map(([membershipId, newRole]): MembershipChange => ({
        kind: "CHANGE_ROLE",
        membershipId,
        newRole,
      })),
  );
}

const activeAdmins = (ms: readonly MembershipView[]) =>
  ms.filter((m) => m.status === "ACTIVE" && isAdminRole(m.role));

/** Model of a successfully applied change. */
function apply(
  ms: readonly MembershipView[],
  c: MembershipChange,
): MembershipView[] {
  return ms.map((m) => {
    if (m.membershipId !== c.membershipId) return m;
    return c.kind === "CHANGE_ROLE"
      ? { ...m, role: c.newRole }
      : { ...m, status: "REMOVED" };
  });
}

/**
 * Feature: pl-003, Property 5 (pure model): Last-admin protection
 * **Validates: Requirements FR-053**
 */
test("Property 5: with exactly one ACTIVE admin, demote/remove/leave of that admin is rejected", () => {
  const scenario = fc
    .tuple(
      fc.array(
        fc.constantFrom<string>(
          "DONOR_STAFF",
          "NGO_STAFF",
          "DELIVERY_OPERATOR",
        ),
        { maxLength: 6 },
      ),
      fc.constantFrom<string>(...ADMIN_ROLES),
      fc.nat(6),
    )
    .map(([nonAdmins, admin, pos]) => {
      const rows: MembershipView[] = nonAdmins.map((role, i) => ({
        membershipId: `s${i}`,
        status: "ACTIVE",
        role,
      }));
      rows.splice(Math.min(pos, rows.length), 0, {
        membershipId: "admin",
        status: "ACTIVE",
        role: admin,
      });
      return rows;
    });
  fc.assert(
    fc.property(
      scenario,
      fc.constantFrom<string>(
        "DONOR_STAFF",
        "NGO_STAFF",
        "DELIVERY_OPERATOR",
        "PLATFORM_ADMIN",
      ),
      (members, demotedTo) => {
        assert.equal(activeAdmins(members).length, 1);
        assert.equal(
          wouldLoseLastAdmin(members, {
            kind: "REMOVE",
            membershipId: "admin",
          }),
          true,
        );
        assert.equal(
          wouldLoseLastAdmin(members, { kind: "LEAVE", membershipId: "admin" }),
          true,
        );
        assert.equal(
          wouldLoseLastAdmin(members, {
            kind: "CHANGE_ROLE",
            membershipId: "admin",
            newRole: demotedTo,
          }),
          true,
        );
      },
    ),
    { numRuns: 200 },
  );
});

test("Property 5: wouldLoseLastAdmin is true iff the change leaves zero ACTIVE admins from at least one before", () => {
  fc.assert(
    fc.property(
      membersArb.chain((ms) => fc.tuple(fc.constant(ms), changeArb(ms))),
      ([members, change]) => {
        const before = activeAdmins(members).length;
        const after = activeAdmins(apply(members, change)).length;
        assert.equal(
          wouldLoseLastAdmin(members, change),
          before >= 1 && after === 0,
        );
      },
    ),
    { numRuns: 500 },
  );
});

test("Property 5: two attempts against one admin, applied through the guard, never succeed and an admin remains", () => {
  fc.assert(
    fc.property(
      fc.constantFrom<string>(...ADMIN_ROLES),
      fc.array(fc.constantFrom<string>("DONOR_STAFF", "NGO_STAFF"), {
        maxLength: 4,
      }),
      fc.array(
        fc.oneof(
          fc.constant<"REMOVE" | "LEAVE" | string>("REMOVE"),
          fc.constant<"REMOVE" | "LEAVE" | string>("LEAVE"),
          fc.constantFrom<string>(
            "DONOR_STAFF",
            "NGO_STAFF",
            "DELIVERY_OPERATOR",
          ),
        ),
        { minLength: 2, maxLength: 2 },
      ),
      (adminRole, staff, attempts) => {
        let members: MembershipView[] = [
          { membershipId: "admin", status: "ACTIVE", role: adminRole },
          ...staff.map((role, i) => ({
            membershipId: `s${i}`,
            status: "ACTIVE",
            role,
          })),
        ];
        let successes = 0;
        for (const a of attempts) {
          const change: MembershipChange =
            a === "REMOVE" || a === "LEAVE"
              ? { kind: a, membershipId: "admin" }
              : { kind: "CHANGE_ROLE", membershipId: "admin", newRole: a };
          if (!wouldLoseLastAdmin(members, change)) {
            successes++;
            members = apply(members, change);
          }
        }
        assert.equal(successes, 0);
        assert.ok(activeAdmins(members).length >= 1);
      },
    ),
    { numRuns: 200 },
  );
});

test("Property 5: any sequence of guarded changes never takes an Organization with an admin to zero admins", () => {
  fc.assert(
    fc.property(
      membersArb
        .filter((ms) => activeAdmins(ms).length >= 1)
        .chain((ms) =>
          fc.tuple(fc.constant(ms), fc.array(changeArb(ms), { maxLength: 10 })),
        ),
      ([initial, changes]) => {
        let members = initial;
        for (const c of changes) {
          if (!wouldLoseLastAdmin(members, c)) members = apply(members, c);
          assert.ok(activeAdmins(members).length >= 1);
        }
      },
    ),
    { numRuns: 300 },
  );
});
