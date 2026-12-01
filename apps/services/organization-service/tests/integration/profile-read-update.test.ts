import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { createReadOrganization } from "../../src/modules/organization/application/read-organization.ts";
import { createRegisterOrganization } from "../../src/modules/organization/application/register-organization.ts";
import { createUpdateProfile } from "../../src/modules/organization/application/update-profile.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createOrganizationsRouter } from "../../src/modules/organization/presentation/routes/organizations.router.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 7.2. AC-004, AC-005, FR-011 to FR-014, FR-017, FR-066 through the real router, tenant
// resolver, unit of work, repositories, audit writer and outbox writer on the local PostGIS container.

type Json = Record<string, unknown>;

describe(
  "profile update, organization read, listing and public profile",
  { skip: SKIP_REASON },
  () => {
    let h: Harness;
    let provider: TestAuthProvider;
    let server: Server;
    let base = "";
    const users: string[] = [];
    const newUser = (): string => {
      const id = randomUUID();
      users.push(id);
      return id;
    };

    before(async () => {
      h = await createHarness();
      provider = await TestAuthProvider.create();
      const app = express();
      app.use(correlationIdMiddleware());
      app.use(
        createOrganizationsRouter({
          auth: {
            authProvider: provider,
            accounts: { findForInternal: () => Promise.resolve(null) },
          },
          registerOrganization: createRegisterOrganization({ uow: h.uow }),
          readOrganization: createReadOrganization({ uow: h.uow }),
          updateProfile: createUpdateProfile({ uow: h.uow }),
          tenant: {
            denialAudit: createDenialAuditRecorder(h.uow),
            memberships: {
              findActiveMembership: async (organizationId, userId) => {
                const row = await h.prisma.membership.findFirst({
                  where: { organizationId, userId, status: "ACTIVE" },
                  select: {
                    role: true,
                    organization: { select: { status: true } },
                  },
                });
                return row === null
                  ? null
                  : {
                      role: row.role,
                      organizationStatus: row.organization.status,
                    };
              },
            },
          },
        }),
      );
      app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    after(async () => {
      server?.close();
      if (h !== undefined) {
        await h.admin.query(
          "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
          [h.orgIds],
        );
        await h.admin.query(
          "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
          [users],
        );
        await h.admin.query(
          "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
          [users],
        );
      }
      await h?.close();
    });

    async function call(
      method: string,
      path: string,
      user: string,
      body?: unknown,
    ): Promise<{ status: number; json: Json; cc: string | null }> {
      const token = await provider.issueToken({ sub: user });
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-correlation-id": `corr-${h.tag}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return {
        status: response.status,
        json: (await response.json()) as Json,
        cc: response.headers.get("cache-control"),
      };
    }
    const code = (r: { json: Json }): unknown =>
      (r.json["error"] as { code?: unknown } | undefined)?.code;

    /** Creates an organization with an admin and optionally a staff member and a status. */
    async function setup(status = "PENDING") {
      const admin = newUser();
      const staff = newUser();
      const id = await h.newOrganization(admin, "DONOR");
      await h.uow.run(({ repositories }) =>
        repositories.memberships.add(
          h.scopeFor(id, admin),
          staff,
          "DONOR_STAFF",
        ),
      );
      await setStatus(id, status);
      return { id, admin, staff };
    }
    async function setStatus(id: string, status: string): Promise<void> {
      await h.admin.query(
        "UPDATE organization.organization SET status = $2, status_before_suspension = $3 WHERE id = $1",
        [id, status, status === "SUSPENDED" ? "VERIFIED" : null],
      );
    }
    async function scalar(sql: string, args: unknown[]): Promise<unknown> {
      return (await h.admin.query(sql, args)).rows[0]?.["v"];
    }

    for (const status of ["PENDING", "REJECTED", "SUSPENDED"]) {
      test(`AC-004: a non-member gets 404 NOT_FOUND for the public profile of a ${status} organization`, async () => {
        const { id } = await setup(status);
        const r = await call(
          "GET",
          `/api/v1/organizations/${id}/public-profile`,
          newUser(),
        );
        assert.equal(r.status, 404);
        assert.equal(code(r), "NOT_FOUND");
        assert.ok(!JSON.stringify(r.json).includes("Display"));
      });
    }

    test("AC-005: a non-member gets only display name, label and description of a VERIFIED organization", async () => {
      const { id } = await setup("VERIFIED");
      const r = await call(
        "GET",
        `/api/v1/organizations/${id}/public-profile`,
        newUser(),
      );
      assert.equal(r.status, 200);
      assert.deepEqual(Object.keys(r.json).sort(), [
        "description",
        "displayName",
        "id",
        "organizationType",
        "publicLabel",
      ]);
      assert.equal(r.json["displayName"], `Display ${h.tag}`);
      assert.ok(!JSON.stringify(r.json).includes("Legal"));
    });

    test("public profile of an unknown or malformed id is 404", async () => {
      const user = newUser();
      assert.equal(
        (
          await call(
            "GET",
            `/api/v1/organizations/${randomUUID()}/public-profile`,
            user,
          )
        ).status,
        404,
      );
      assert.equal(
        (
          await call(
            "GET",
            "/api/v1/organizations/not-a-uuid/public-profile",
            user,
          )
        ).status,
        404,
      );
    });

    test("FR-014: staff see public fields, admins also see the legal name, outsiders get 404 and a DENIED audit", async () => {
      const { id, admin, staff } = await setup("PENDING");
      const s = await call("GET", `/api/v1/organizations/${id}`, staff);
      assert.equal(s.status, 200);
      assert.equal(s.cc, "no-store");
      assert.equal(s.json["callerRole"], "DONOR_STAFF");
      assert.equal(s.json["status"], "PENDING");
      assert.ok(!("legalName" in s.json));
      assert.ok(!JSON.stringify(s.json).includes("Legal"));

      const a = await call("GET", `/api/v1/organizations/${id}`, admin);
      assert.equal(a.status, 200);
      assert.equal(a.json["legalName"], `Legal ${h.tag}`);

      const outsider = newUser();
      const o = await call("GET", `/api/v1/organizations/${id}`, outsider);
      assert.equal(o.status, 404);
      assert.equal(
        await scalar(
          "SELECT count(*)::int AS v FROM organization.audit_event WHERE actor = $1 AND outcome = 'DENIED'",
          [outsider],
        ),
        1,
      );
    });

    test("FR-011 and FR-017: update bumps the version once, changes both profiles and emits one event for a display name change", async () => {
      const { id, admin } = await setup("VERIFIED");
      const before = await call("GET", `/api/v1/organizations/${id}`, admin);
      const version = before.json["aggregateVersion"] as number;
      const r = await call(
        "PATCH",
        `/api/v1/organizations/${id}/profile`,
        admin,
        {
          expectedVersion: version,
          displayName: "Renamed Bakery",
          legalName: "Renamed Legal Ltd",
          description: "New description",
        },
      );
      assert.equal(r.status, 200);
      assert.equal(r.cc, "no-store");
      assert.equal(r.json["aggregateVersion"], version + 1);
      assert.equal(r.json["displayName"], "Renamed Bakery");
      assert.equal(r.json["legalName"], "Renamed Legal Ltd");
      assert.equal(r.json["description"], "New description");

      const events = await h.admin.query(
        "SELECT payload FROM organization.outbox WHERE payload->>'eventType' = 'OrganizationPublicProfileChanged' AND payload->>'aggregateId' = $1",
        [id],
      );
      assert.equal(events.rowCount, 1);
      const envelope = events.rows[0]?.["payload"] as { payload: Json };
      assert.equal(envelope.payload["displayName"], "Renamed Bakery");
      assert.equal(envelope.payload["aggregateVersion"], version + 1);
      assert.ok(!JSON.stringify(envelope).includes("Renamed Legal"));

      const audit = await h.admin.query(
        "SELECT metadata FROM organization.audit_event WHERE actor = $1 AND action = 'profile.change'",
        [admin],
      );
      assert.equal(audit.rowCount, 1);
      assert.ok(!JSON.stringify(audit.rows[0]).includes("Renamed"));

      const pub = await call(
        "GET",
        `/api/v1/organizations/${id}/public-profile`,
        newUser(),
      );
      assert.equal(pub.json["displayName"], "Renamed Bakery");
    });

    test("FR-017: a change that leaves the display name as is emits no event", async () => {
      const { id, admin } = await setup("VERIFIED");
      const r = await call(
        "PATCH",
        `/api/v1/organizations/${id}/profile`,
        admin,
        {
          expectedVersion: 1,
          displayName: `Display ${h.tag}`,
          publicLabel: "Open daily",
        },
      );
      assert.equal(r.status, 200);
      assert.equal(r.json["publicLabel"], "Open daily");
      assert.equal(
        await scalar(
          "SELECT count(*)::int AS v FROM organization.outbox WHERE payload->>'eventType' = 'OrganizationPublicProfileChanged' AND payload->>'aggregateId' = $1",
          [id],
        ),
        0,
      );
    });

    test("FR-012: a stale expectedVersion is 409 VERSION_CONFLICT and changes nothing", async () => {
      const { id, admin } = await setup("VERIFIED");
      const r = await call(
        "PATCH",
        `/api/v1/organizations/${id}/profile`,
        admin,
        {
          expectedVersion: 99,
          displayName: "Should Not Apply",
          legalName: "Should Not Apply Legal",
        },
      );
      assert.equal(r.status, 409);
      assert.equal(code(r), "VERSION_CONFLICT");
      const row = await h.admin.query(
        "SELECT o.aggregate_version AS v, p.display_name AS d, l.legal_name AS l FROM organization.organization o JOIN organization.public_profile p ON p.organization_id = o.id JOIN organization.private_profile l ON l.organization_id = o.id WHERE o.id = $1",
        [id],
      );
      assert.equal(row.rows[0]?.["v"], 1);
      assert.equal(row.rows[0]?.["d"], `Display ${h.tag}`);
      assert.equal(row.rows[0]?.["l"], `Legal ${h.tag}`);
    });

    test("FR-012: two concurrent updates with the same version commit exactly one", async () => {
      const { id, admin } = await setup("VERIFIED");
      const patch = (name: string) =>
        call("PATCH", `/api/v1/organizations/${id}/profile`, admin, {
          expectedVersion: 1,
          displayName: name,
        });
      const results = await Promise.all([patch("Name A"), patch("Name B")]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      assert.equal(
        await scalar(
          "SELECT aggregate_version::int AS v FROM organization.organization WHERE id = $1",
          [id],
        ),
        2,
      );
    });

    test("FR-055 and FR-056: staff get 403 and a suspended organization rejects the update", async () => {
      const { id, admin, staff } = await setup("VERIFIED");
      const s = await call(
        "PATCH",
        `/api/v1/organizations/${id}/profile`,
        staff,
        { expectedVersion: 1, displayName: "X" },
      );
      assert.equal(s.status, 403);
      assert.equal(code(s), "FORBIDDEN");
      await setStatus(id, "SUSPENDED");
      const r = await call(
        "PATCH",
        `/api/v1/organizations/${id}/profile`,
        admin,
        { expectedVersion: 1, displayName: "X" },
      );
      assert.equal(r.status, 403);
      assert.equal(code(r), "ORGANIZATION_SUSPENDED");
    });

    test("FR-066: the list contains only organizations where the caller has an ACTIVE membership, with no private fields", async () => {
      const a = await setup("VERIFIED");
      const b = await setup("PENDING");
      const r = await call("GET", "/api/v1/organizations", a.staff);
      assert.equal(r.status, 200);
      const items = r.json["items"] as Json[];
      assert.deepEqual(
        items.map((i) => i["id"]),
        [a.id],
      );
      assert.equal(items[0]?.["role"], "DONOR_STAFF");
      assert.equal(items[0]?.["displayName"], `Display ${h.tag}`);
      assert.ok(!JSON.stringify(r.json).includes("Legal"));
      assert.ok(!JSON.stringify(r.json).includes(b.id));

      await h.admin.query(
        "UPDATE organization.membership SET status = 'REMOVED' WHERE organization_id = $1 AND user_id = $2",
        [a.id, a.staff],
      );
      const after = await call("GET", "/api/v1/organizations", a.staff);
      assert.deepEqual(after.json["items"], []);
    });
  },
);
