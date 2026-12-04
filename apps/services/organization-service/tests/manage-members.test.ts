import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createManageMembers } from "../src/modules/organization/application/manage-members.ts";
import type {
  OrganizationRole,
  OrganizationType,
} from "../src/modules/organization/domain/role-compatibility.ts";
import { ROLES_BY_ORGANIZATION_TYPE } from "../src/modules/organization/domain/role-compatibility.ts";
import { createTenantScope } from "../src/modules/organization/domain/tenant-scope.ts";

// PL-003 task 9.2 unit tests: use-case rules against an in-memory unit of work. The database
// behaviour (row lock, SQL, history, outbox) is covered by tests/integration/members.test.ts.

interface Row {
  id: string;
  organizationId: string;
  userId: string;
  role: OrganizationRole;
  status: "ACTIVE" | "REMOVED";
  createdAt: Date;
}

function setup(opts: {
  type?: OrganizationType;
  status?: string;
  members: Array<[string, OrganizationRole]>;
}) {
  const orgId = "00000000-0000-4000-8000-000000000001";
  const rows: Row[] = opts.members.map(([userId, role], i) => ({
    id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`,
    organizationId: orgId,
    userId,
    role,
    status: "ACTIVE",
    createdAt: new Date(2024, 0, 1, 0, 0, i),
  }));
  const history: unknown[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const events: Array<{ eventType: string; payload: Record<string, unknown> }> =
    [];
  const active = () => rows.filter((r) => r.status === "ACTIVE");
  const context = {
    tx: {
      onCommit: () => undefined,
      client: {
        $queryRaw: () =>
          Promise.resolve([
            {
              organization_type: opts.type ?? "DONOR",
              status: opts.status ?? "VERIFIED",
            },
          ]),
      },
    },
    repositories: {
      memberships: {
        findActiveByUser: (_s: unknown, userId: string) =>
          Promise.resolve(active().find((r) => r.userId === userId) ?? null),
        listActive: () => Promise.resolve(active()),
        changeRole: (_s: unknown, id: string, role: OrganizationRole) => {
          const r = active().find((x) => x.id === id);
          if (r) r.role = role;
          return Promise.resolve(r !== undefined);
        },
        remove: (_s: unknown, id: string) => {
          const r = active().find((x) => x.id === id);
          if (r) r.status = "REMOVED";
          return Promise.resolve(r !== undefined);
        },
        appendHistory: (_s: unknown, entry: unknown) => {
          history.push(entry);
          return Promise.resolve();
        },
      },
    },
    audit: {
      record: (input: Record<string, unknown>) => {
        audits.push(input);
        return Promise.resolve();
      },
    },
    outbox: {
      add: (event: { eventType: string; payload: Record<string, unknown> }) => {
        events.push(event);
        return Promise.resolve();
      },
    },
  };
  const uow = {
    run: (work: (c: typeof context) => Promise<unknown>) => work(context),
    asCommonUnitOfWork: () => {
      throw new Error("unused");
    },
  };
  const manage = createManageMembers({
    uow: uow as never,
    newId: () => "11111111-1111-4111-8111-111111111111",
  });
  const scopeFor = (userId: string) =>
    createTenantScope({
      organizationId: orgId,
      callerUserId: userId,
      callerRole: rows.find((r) => r.userId === userId)?.role ?? "DONOR_ADMIN",
    });
  return { manage, rows, history, audits, events, scopeFor };
}

const rejects = (code: string) => (e: unknown) =>
  (e as { code?: string }).code === code;

describe("manage-members use cases", () => {
  test("changeRole applies a compatible role, appends history, audits and emits MembershipChanged", async () => {
    const t = setup({
      members: [
        ["a", "DONOR_ADMIN"],
        ["b", "DONOR_STAFF"],
      ],
    });
    const out = await t.manage.changeRole({
      scope: t.scopeFor("a"),
      membershipId: t.rows[1]!.id,
      role: "DONOR_ADMIN",
      correlationId: "c-1",
    });
    assert.equal(out.role, "DONOR_ADMIN");
    assert.equal(t.rows[1]!.role, "DONOR_ADMIN");
    assert.equal(t.history.length, 1);
    assert.equal(t.audits[0]?.["action"], "membership.role_change");
    assert.equal(t.events[0]?.eventType, "MembershipChanged");
    assert.equal(t.events[0]?.payload["action"], "ROLE_CHANGED");
    assert.equal(t.events[0]?.payload["role"], "DONOR_ADMIN");
  });

  test("AC-008: every role that is not one of the two roles of the type is 422, including PLATFORM_ADMIN", async () => {
    const types = Object.keys(ROLES_BY_ORGANIZATION_TYPE) as OrganizationType[];
    for (const type of types) {
      const adminRole = ROLES_BY_ORGANIZATION_TYPE[type][0]!;
      const staffRole = ROLES_BY_ORGANIZATION_TYPE[type][1]!;
      const incompatible = [
        ...types
          .filter((o) => o !== type)
          .flatMap((o) => ROLES_BY_ORGANIZATION_TYPE[o]),
        "PLATFORM_ADMIN",
      ];
      for (const role of incompatible) {
        const t = setup({
          type,
          members: [
            ["a", adminRole],
            ["b", staffRole],
          ],
        });
        await assert.rejects(
          t.manage.changeRole({
            scope: t.scopeFor("a"),
            membershipId: t.rows[1]!.id,
            role,
            correlationId: "c",
          }),
          rejects("ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE"),
          `${type} x ${role}`,
        );
        assert.equal(t.rows[1]!.role, staffRole);
        assert.equal(t.history.length, 0);
      }
    }
  });

  test("an unknown role value is VALIDATION_FAILED, not an incompatible pair", async () => {
    const t = setup({ members: [["a", "DONOR_ADMIN"]] });
    await assert.rejects(
      t.manage.changeRole({
        scope: t.scopeFor("a"),
        membershipId: t.rows[0]!.id,
        role: "KING",
        correlationId: "c",
      }),
      rejects("VALIDATION_FAILED"),
    );
  });

  test("AC-009: demoting, removing or leaving as the only admin is LAST_ADMIN_PROTECTED", async () => {
    const t = setup({
      members: [
        ["a", "DONOR_ADMIN"],
        ["b", "DONOR_STAFF"],
      ],
    });
    const self = t.rows[0]!.id;
    await assert.rejects(
      t.manage.changeRole({
        scope: t.scopeFor("a"),
        membershipId: self,
        role: "DONOR_STAFF",
        correlationId: "c",
      }),
      rejects("LAST_ADMIN_PROTECTED"),
    );
    await assert.rejects(
      t.manage.remove({
        scope: t.scopeFor("a"),
        membershipId: self,
        correlationId: "c",
      }),
      rejects("LAST_ADMIN_PROTECTED"),
    );
    await assert.rejects(
      t.manage.leave({ scope: t.scopeFor("a"), correlationId: "c" }),
      rejects("LAST_ADMIN_PROTECTED"),
    );
    assert.equal(t.rows[0]!.status, "ACTIVE");
    assert.equal(t.history.length, 0);
    assert.equal(t.events.length, 0);
  });

  test("an admin may leave when another admin remains, and the event action is LEFT", async () => {
    const t = setup({
      members: [
        ["a", "DONOR_ADMIN"],
        ["b", "DONOR_ADMIN"],
      ],
    });
    await t.manage.leave({ scope: t.scopeFor("a"), correlationId: "c" });
    assert.equal(t.rows[0]!.status, "REMOVED");
    assert.equal(t.events[0]?.payload["action"], "LEFT");
    assert.equal((t.history[0] as { action: string }).action, "LEFT");
  });

  test("remove marks REMOVED with a REMOVED history row", async () => {
    const t = setup({
      members: [
        ["a", "DONOR_ADMIN"],
        ["b", "DONOR_STAFF"],
      ],
    });
    const out = await t.manage.remove({
      scope: t.scopeFor("a"),
      membershipId: t.rows[1]!.id,
      correlationId: "c",
    });
    assert.equal(out.status, "REMOVED");
    assert.equal(t.events[0]?.payload["action"], "REMOVED");
    assert.equal(t.audits[0]?.["action"], "membership.remove");
  });

  test("FR-055: a staff caller is FORBIDDEN even if the route gate was bypassed", async () => {
    const t = setup({
      members: [
        ["a", "DONOR_ADMIN"],
        ["b", "DONOR_STAFF"],
      ],
    });
    await assert.rejects(
      t.manage.remove({
        scope: t.scopeFor("b"),
        membershipId: t.rows[0]!.id,
        correlationId: "c",
      }),
      rejects("FORBIDDEN"),
    );
    assert.equal(t.rows[0]!.status, "ACTIVE");
  });

  test("FR-056: writes are ORGANIZATION_SUSPENDED but leave is allowed", async () => {
    const t = setup({
      status: "SUSPENDED",
      members: [
        ["a", "DONOR_ADMIN"],
        ["b", "DONOR_STAFF"],
      ],
    });
    await assert.rejects(
      t.manage.changeRole({
        scope: t.scopeFor("a"),
        membershipId: t.rows[1]!.id,
        role: "DONOR_ADMIN",
        correlationId: "c",
      }),
      rejects("ORGANIZATION_SUSPENDED"),
    );
    await assert.rejects(
      t.manage.remove({
        scope: t.scopeFor("a"),
        membershipId: t.rows[1]!.id,
        correlationId: "c",
      }),
      rejects("ORGANIZATION_SUSPENDED"),
    );
    await t.manage.leave({ scope: t.scopeFor("b"), correlationId: "c" });
    assert.equal(t.rows[1]!.status, "REMOVED");
  });

  test("a membership that is not in the organization is NOT_FOUND", async () => {
    const t = setup({ members: [["a", "DONOR_ADMIN"]] });
    await assert.rejects(
      t.manage.remove({
        scope: t.scopeFor("a"),
        membershipId: "22222222-2222-4222-8222-222222222222",
        correlationId: "c",
      }),
      rejects("NOT_FOUND"),
    );
  });
});
