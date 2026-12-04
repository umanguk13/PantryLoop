import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  createManageInvitations,
  hashInvitationCode,
} from "../src/modules/organization/application/manage-invitations.ts";
import { createTenantScope } from "../src/modules/organization/domain/tenant-scope.ts";

// PL-003 task 9.1 unit tests. The database behaviour (row locks, unique index, concurrency) is
// covered by tests/integration/invitations.test.ts.

const SECRET = "s".repeat(40);
const ORG = "00000000-0000-4000-8000-000000000001";

const scope = createTenantScope({
  organizationId: ORG,
  callerUserId: "admin-1",
  callerRole: "DONOR_ADMIN",
});

const code = (c: string) => (e: unknown) => (e as { code?: string }).code === c;

/** A unit of work that fails the test when anything touches it. */
const untouchedUow = {
  run: () => {
    throw new Error("the unit of work must not be used");
  },
  asCommonUnitOfWork: () => {
    throw new Error("unused");
  },
};

function createSetup() {
  const stored: Array<{ role: string; codeHash: string; expiresAt: Date }> = [];
  const audits: Array<Record<string, unknown>> = [];
  const context = {
    tx: {
      onCommit: () => undefined,
      client: {
        $queryRaw: () =>
          Promise.resolve([{ organization_type: "DONOR", status: "VERIFIED" }]),
      },
    },
    repositories: {
      memberships: {
        findActiveByUser: () =>
          Promise.resolve({
            id: "m-1",
            userId: "admin-1",
            role: "DONOR_ADMIN",
          }),
      },
      invitations: {
        create: (
          _s: unknown,
          input: { role: string; codeHash: string; expiresAt: Date },
        ) => {
          stored.push(input);
          return Promise.resolve({
            id: "i-1",
            organizationId: ORG,
            role: input.role,
            status: "PENDING",
            createdByUserId: "admin-1",
            expiresAt: input.expiresAt,
            acceptedByUserId: null,
            createdAt: new Date("2030-01-01T00:00:00Z"),
          });
        },
      },
    },
    audit: {
      record: (input: Record<string, unknown>) => {
        audits.push(input);
        return Promise.resolve();
      },
    },
    outbox: { add: () => Promise.resolve() },
  };
  const uow = {
    run: (work: (c: typeof context) => Promise<unknown>) => work(context),
    asCommonUnitOfWork: () => {
      throw new Error("unused");
    },
  };
  return { uow, stored, audits };
}

describe("manage-invitations policy (OD-03, FR-045, AC-023)", () => {
  test("create without a configured lifetime is POLICY_NOT_CONFIGURED and touches nothing", async () => {
    const manage = createManageInvitations({
      uow: untouchedUow as never,
      policy: {},
      hashSecret: SECRET,
    });
    await assert.rejects(
      manage.create({ scope, role: "DONOR_STAFF", correlationId: "c" }),
      code("POLICY_NOT_CONFIGURED"),
    );
  });

  test("create without the hash secret is POLICY_NOT_CONFIGURED", async () => {
    const manage = createManageInvitations({
      uow: untouchedUow as never,
      policy: { invitationLifetimeSeconds: 60 },
      hashSecret: undefined,
    });
    await assert.rejects(
      manage.create({ scope, role: "DONOR_STAFF", correlationId: "c" }),
      code("POLICY_NOT_CONFIGURED"),
    );
  });

  test("accept without a failed-attempt limit is POLICY_NOT_CONFIGURED and touches nothing", async () => {
    const manage = createManageInvitations({
      uow: untouchedUow as never,
      policy: { invitationLifetimeSeconds: 60 },
      hashSecret: SECRET,
    });
    await assert.rejects(
      manage.accept({ userId: "u", code: "x".repeat(32), correlationId: "c" }),
      code("POLICY_NOT_CONFIGURED"),
    );
  });
});

describe("manage-invitations create (FR-044, SEC-006)", () => {
  test("returns the code once, stores only its keyed hash and sets expiry from the lifetime", async () => {
    const t = createSetup();
    const now = new Date("2030-01-01T00:00:00Z");
    const manage = createManageInvitations({
      uow: t.uow as never,
      policy: { invitationLifetimeSeconds: 3600 },
      hashSecret: SECRET,
      now: () => now,
      generateCode: () => "A".repeat(32),
    });
    const out = await manage.create({
      scope,
      role: "DONOR_STAFF",
      correlationId: "c",
    });
    assert.equal(out.code, "A".repeat(32));
    assert.equal(t.stored.length, 1);
    assert.equal(t.stored[0]?.codeHash, hashInvitationCode(SECRET, out.code));
    assert.notEqual(t.stored[0]?.codeHash, out.code);
    assert.equal(
      t.stored[0]?.expiresAt.toISOString(),
      "2030-01-01T01:00:00.000Z",
    );
    assert.equal(JSON.stringify(t.audits).includes(out.code), false);
  });

  test("the keyed hash depends on the secret", () => {
    assert.notEqual(
      hashInvitationCode("a".repeat(32), "code"),
      hashInvitationCode("b".repeat(32), "code"),
    );
  });

  test("a role of another organization type and PLATFORM_ADMIN are 422", async () => {
    for (const role of ["NGO_STAFF", "PLATFORM_ADMIN"]) {
      const t = createSetup();
      const manage = createManageInvitations({
        uow: t.uow as never,
        policy: { invitationLifetimeSeconds: 60 },
        hashSecret: SECRET,
      });
      await assert.rejects(
        manage.create({ scope, role, correlationId: "c" }),
        code("ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE"),
      );
      assert.equal(t.stored.length, 0);
    }
  });

  test("an unknown role is a 400", async () => {
    const t = createSetup();
    const manage = createManageInvitations({
      uow: t.uow as never,
      policy: { invitationLifetimeSeconds: 60 },
      hashSecret: SECRET,
    });
    await assert.rejects(
      manage.create({ scope, role: "ROOT", correlationId: "c" }),
      code("VALIDATION_FAILED"),
    );
  });
});
