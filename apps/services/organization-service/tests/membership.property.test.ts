import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import fc from "fast-check";
import { hashInvitationCode } from "../src/modules/organization/application/manage-invitations.ts";
import { SKIP_REASON } from "./integration/db.ts";
import {
  HASH_SECRET,
  LIFETIME_SECONDS,
  createMembershipApp,
  type MembershipApp,
} from "./support/membership-app.ts";

// PL-003 task 9.4. Application-level properties 4, 6, 7 and 8 on the real database, through the
// real routers. Run counts are small on purpose: every run creates an organization and rows.
// Run with --test-concurrency=1.

const RUNS = { numRuns: 6 };

const ROLES = [
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
  "PLATFORM_ADMIN",
] as const;
// FR-040 table, written independently of the implementation. Only DONOR and NGO fixtures exist.
const COMPATIBLE: Record<"DONOR" | "NGO", string[]> = {
  DONOR: ["DONOR_ADMIN", "DONOR_STAFF"],
  NGO: ["NGO_ADMIN", "NGO_STAFF"],
};

const typeArb = fc.constantFrom<"DONOR" | "NGO">("DONOR", "NGO");
const roleArb = fc.constantFrom<string>(...ROLES);

function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((v) => hasKey(v, key));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).some(([k, v]) => k === key || hasKey(v, key));
  }
  return false;
}

describe("membership properties (real database)", { skip: SKIP_REASON }, () => {
  let app: MembershipApp;
  let seq = 0;
  const name = (prefix: string): string => `${prefix}-${String(seq++)}`;

  before(async () => {
    app = await createMembershipApp();
  });
  after(async () => {
    await app?.close();
  });

  test("Property 4 (application level): invitation and role change succeed iff the pair is in the table", async () => {
    // **Validates: Requirements FR-041**
    await fc.assert(
      fc.asyncProperty(typeArb, roleArb, async (type, role) => {
        const compatible = COMPATIBLE[type].includes(role);
        const prefix = `${type}_`;
        const admin = app.user(name("p4-admin"));
        const staff = app.user(name("p4-staff"));
        const { orgId, ids } = await app.fixture(
          admin,
          [[staff, `${prefix}STAFF` as "DONOR_STAFF"]],
          type,
        );

        const invited = await app.call(
          "POST",
          `/api/v1/organizations/${orgId}/invitations`,
          admin,
          { role },
        );
        const changed = await app.call(
          "PATCH",
          `/api/v1/organizations/${orgId}/members/${ids[staff]}`,
          admin,
          { role },
        );
        if (compatible) {
          assert.equal(invited.status, 201, invited.raw);
          assert.equal(changed.status, 200, changed.raw);
        } else {
          for (const r of [invited, changed]) {
            assert.equal(r.status, 422, r.raw);
            assert.equal(
              r.json.error?.code,
              "ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE",
            );
          }
        }
        const stored = await app.h.admin.query(
          "SELECT role::text AS role FROM organization.membership WHERE organization_id = $1",
          [orgId],
        );
        assert.ok(
          stored.rows.every((x) => x["role"] !== "PLATFORM_ADMIN"),
          "no PLATFORM_ADMIN membership may exist",
        );
        assert.equal(
          await app.count(
            "SELECT count(*)::int AS n FROM organization.invitation WHERE organization_id = $1",
            [orgId],
          ),
          compatible ? 1 : 0,
        );
      }),
      RUNS,
    );
  });

  test("Property 6: the next snapshot and authorization decision reflect a role change, removal or leave", async () => {
    // **Validates: Requirements FR-054**
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("DEMOTE", "PROMOTE", "REMOVE", "LEAVE"),
        async (transition) => {
          const admin = app.user(name("p6-admin"));
          const user = app.user(name("p6-user"));
          const startRole =
            transition === "PROMOTE" ? "DONOR_STAFF" : "DONOR_ADMIN";
          const { orgId, ids } = await app.fixture(admin, [[user, startRole]]);
          const members = `/api/v1/organizations/${orgId}/members`;
          const invitePath = `/api/v1/organizations/${orgId}/invitations`;
          const canInvite = async (): Promise<number> =>
            (await app.call("POST", invitePath, user, { role: "DONOR_STAFF" }))
              .status;
          const roleSeenByAdmin = async (): Promise<string | undefined> =>
            (await app.call("GET", members, admin)).json.members?.find(
              (m) => m.userId === user,
            )?.role;

          // Before: the starting state is honored.
          assert.equal(await roleSeenByAdmin(), startRole);
          assert.equal(
            await canInvite(),
            startRole === "DONOR_ADMIN" ? 201 : 403,
          );

          if (transition === "DEMOTE") {
            const r = await app.call(
              "PATCH",
              `${members}/${ids[user]}`,
              admin,
              {
                role: "DONOR_STAFF",
              },
            );
            assert.equal(r.status, 200, r.raw);
            assert.equal(await roleSeenByAdmin(), "DONOR_STAFF");
            assert.equal(await canInvite(), 403);
            assert.equal((await app.call("GET", members, user)).status, 200);
          } else if (transition === "PROMOTE") {
            const r = await app.call(
              "PATCH",
              `${members}/${ids[user]}`,
              admin,
              {
                role: "DONOR_ADMIN",
              },
            );
            assert.equal(r.status, 200, r.raw);
            assert.equal(await roleSeenByAdmin(), "DONOR_ADMIN");
            assert.equal(await canInvite(), 201);
          } else {
            const r =
              transition === "REMOVE"
                ? await app.call("DELETE", `${members}/${ids[user]}`, admin)
                : await app.call("POST", `${members}/me/leave`, user);
            assert.equal(r.status, 200, r.raw);
            assert.equal(await roleSeenByAdmin(), undefined);
            assert.equal((await app.call("GET", members, user)).status, 404);
            assert.equal(await canInvite(), 404);
          }
        },
      ),
      RUNS,
    );
  });

  test("Property 7: a code accepted twice (sequentially or concurrently) creates at most one membership", async () => {
    // **Validates: Requirements FR-047, FR-050**
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.integer({ min: 2, max: 3 }),
        async (concurrent, acceptors) => {
          const admin = app.user(name("p7-admin"));
          const { orgId } = await app.fixture(admin);
          const { code } = await app.invite(orgId, admin, "DONOR_STAFF");
          const users = Array.from({ length: acceptors }, () =>
            app.user(name("p7-user")),
          );
          const results = concurrent
            ? await Promise.all(users.map((u) => app.accept(u, code)))
            : [
                await app.accept(users[0] as string, code),
                ...(await Promise.all([
                  app.accept(users[1] as string, code),
                  ...users.slice(2).map((u) => app.accept(u, code)),
                ])),
              ];
          const ok = results.filter((r) => r.status === 200);
          const failed = results.filter((r) => r.status !== 200);
          assert.equal(ok.length, 1, JSON.stringify(results.map((r) => r.raw)));
          for (const r of failed) {
            assert.equal(r.status, 404, r.raw);
            assert.equal(r.json.error?.code, "INVITATION_INVALID");
          }
          assert.equal(
            await app.count(
              "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = ANY($2::text[])",
              [orgId, users],
            ),
            1,
          );
          // Re-accepting by the winner is also the uniform failure.
          const winner = users[results.indexOf(ok[0] as (typeof results)[0])];
          const again = await app.accept(winner as string, code);
          assert.equal(again.status, 404);
          assert.equal(again.json.error?.code, "INVITATION_INVALID");
        },
      ),
      RUNS,
    );
  });

  test("Property 7: unknown, expired, revoked and used codes get an identical response", async () => {
    // **Validates: Requirements FR-048, FR-050**
    const strip = (r: { status: number; json: { error?: object } }): string =>
      JSON.stringify({
        status: r.status,
        error: { ...r.json.error, correlationId: undefined },
      });
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("UNKNOWN", "EXPIRED", "REVOKED", "USED"),
        fc.stringMatching(/^[A-Za-z0-9]{32}$/),
        async (cause, randomCode) => {
          const admin = app.user(name("p7u-admin"));
          const user = app.user(name("p7u-user"));
          const other = app.user(name("p7u-other"));
          const { orgId } = await app.fixture(admin);
          let code = randomCode;
          if (cause !== "UNKNOWN") {
            const inv = await app.invite(orgId, admin, "DONOR_STAFF");
            code = inv.code;
            if (cause === "REVOKED") {
              const r = await app.call(
                "DELETE",
                `/api/v1/organizations/${orgId}/invitations/${inv.invitationId}`,
                admin,
              );
              assert.equal(r.status, 200, r.raw);
            } else if (cause === "USED") {
              assert.equal((await app.accept(other, code)).status, 200);
            }
          }
          if (cause === "EXPIRED") {
            app.setClock(
              () => new Date(Date.now() + (LIFETIME_SECONDS + 60) * 1000),
            );
          }
          let result;
          try {
            result = await app.accept(user, code);
          } finally {
            app.setClock(() => new Date());
          }
          const baseline = await app.accept(user, "Z".repeat(32));
          assert.equal(result.status, 404, result.raw);
          assert.equal(result.json.error?.code, "INVITATION_INVALID");
          assert.equal(strip(result), strip(baseline));
          assert.equal(
            await app.count(
              "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
              [orgId, user],
            ),
            0,
          );
        },
      ),
      RUNS,
    );
  });

  test("Property 8: the plaintext code appears once in the creation response, never in storage or later reads", async () => {
    // **Validates: Requirements SEC-006**
    await fc.assert(
      fc.asyncProperty(typeArb, fc.boolean(), async (type, accept) => {
        const admin = app.user(name("p8-admin"));
        const user = app.user(name("p8-user"));
        const { orgId } = await app.fixture(admin, [], type);
        const role = `${type}_STAFF`;
        const created = await app.call(
          "POST",
          `/api/v1/organizations/${orgId}/invitations`,
          admin,
          { role },
        );
        assert.equal(created.status, 201, created.raw);
        const code = created.json.code as string;
        assert.equal(typeof code, "string");
        assert.ok(code.length > 0);
        assert.equal(created.raw.split(code).length - 1, 1);

        if (accept) {
          assert.equal((await app.accept(user, code)).status, 200);
        }

        const stored = await app.h.admin.query(
          "SELECT i::text AS dump, code_hash FROM organization.invitation i WHERE organization_id = $1",
          [orgId],
        );
        assert.equal(stored.rows.length, 1);
        assert.equal(
          stored.rows[0]?.["code_hash"],
          hashInvitationCode(HASH_SECRET, code),
        );
        assert.equal(
          (stored.rows[0]?.["dump"] as string).includes(code),
          false,
        );

        const listed = await app.call(
          "GET",
          `/api/v1/organizations/${orgId}/invitations`,
          admin,
        );
        assert.equal(listed.status, 200, listed.raw);
        assert.equal(listed.raw.includes(code), false);
        assert.equal(hasKey(listed.json, "code"), false);
        assert.equal(
          listed.raw.includes(hashInvitationCode(HASH_SECRET, code)),
          false,
        );
      }),
      RUNS,
    );
  });
});
