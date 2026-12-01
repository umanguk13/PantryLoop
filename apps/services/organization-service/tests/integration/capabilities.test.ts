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
import { createManageCapabilities } from "../../src/modules/organization/application/manage-capabilities.ts";
import { createWellFormedCapabilityCatalog } from "../../src/modules/organization/infrastructure/policy/capability-catalog.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createCapabilitiesRouter } from "../../src/modules/organization/presentation/routes/capabilities.router.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 8.2. FR-034 to FR-037 through the real router, unit of work, repositories, audit and
// outbox writers and PostgreSQL. The catalog is the well-formed-only default (OD-09 unset).

describe("ngo capabilities", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  const ngoAdmin = randomUUID();
  const ngoStaff = randomUUID();
  const donorAdmin = randomUUID();
  const outsider = randomUUID();
  const users = [ngoAdmin, ngoStaff, donorAdmin, outsider];
  let ngoOrg = "";
  let donorOrg = "";

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    ngoOrg = await h.newOrganization(ngoAdmin, "NGO");
    donorOrg = await h.newOrganization(donorAdmin, "DONOR");
    await h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        h.scopeFor(ngoOrg, ngoAdmin),
        ngoStaff,
        "NGO_STAFF",
      ),
    );

    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createCapabilitiesRouter({
        auth: {
          authProvider: provider,
          accounts: {
            findForInternal: (userId: string) =>
              h.uow.run(({ repositories }) =>
                repositories.accountStatus.findForInternal(userId),
              ),
          },
        },
        memberships: {
          findActiveMembership: (organizationId, userId) =>
            h.uow.run(async ({ repositories }) => {
              const membership =
                await repositories.memberships.findActiveForInternal(
                  organizationId,
                  userId,
                );
              if (membership === null) return null;
              const org =
                await repositories.organizations.findByIdForInternal(
                  organizationId,
                );
              return org === null
                ? null
                : { role: membership.role, organizationStatus: org.status };
            }),
        },
        denialAudit: createDenialAuditRecorder(h.uow),
        manageCapabilities: createManageCapabilities({
          uow: h.uow,
          catalog: createWellFormedCapabilityCatalog(),
        }),
      }),
    );
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    if (h === undefined) return;
    const orgs = h.orgIds;
    await h.admin.query(
      "DELETE FROM organization.capability_version WHERE organization_id = ANY($1::uuid[])",
      [orgs],
    );
    await h.admin.query(
      "DELETE FROM organization.outbox WHERE payload->'payload'->>'organizationId' = ANY($1::text[])",
      [orgs],
    );
    await h.admin.query(
      "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
      [users],
    );
    await h.admin.query(
      "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
      [users],
    );
    await h.close();
  });

  async function call(
    method: "GET" | "PUT",
    org: string,
    sub: string,
    options: { suffix?: string; body?: unknown } = {},
  ): Promise<{ status: number; json: Record<string, any> }> {
    const token = await provider.issueToken({ sub });
    const response = await fetch(
      `${base}/api/v1/organizations/${org}/capabilities${options.suffix ?? ""}`,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      },
    );
    return {
      status: response.status,
      json: (await response.json()) as Record<string, any>,
    };
  }
  const code = (r: { json: Record<string, any> }) =>
    r.json["error"]?.code as string;
  const orgVersion = async (org: string) =>
    (
      await h.admin.query(
        "SELECT aggregate_version FROM organization.organization WHERE id = $1",
        [org],
      )
    ).rows[0]?.["aggregate_version"] as number;
  const events = async (org: string) =>
    (
      await h.admin.query(
        "SELECT payload FROM organization.outbox WHERE event_type = 'NgoCapabilitiesChanged' AND payload->'payload'->>'organizationId' = $1 ORDER BY (payload->'payload'->>'capabilityVersion')::int",
        [org],
      )
    ).rows.map((row) => (row["payload"] as { payload: any }).payload);

  test("FR-035: a DONOR admin is rejected with 422 ORGANIZATION_TYPE_NOT_ALLOWED and nothing is stored", async () => {
    const r = await call("PUT", donorOrg, donorAdmin, {
      body: { expectedVersion: 0, codes: ["COLD_STORAGE"] },
    });
    assert.equal(r.status, 422);
    assert.equal(code(r), "ORGANIZATION_TYPE_NOT_ALLOWED");
    const n = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.capability_version WHERE organization_id = $1",
      [donorOrg],
    );
    assert.equal(n.rows[0]?.["n"], 0);
    assert.equal(
      (await call("GET", donorOrg, donorAdmin, { suffix: "/versions" })).status,
      422,
    );
  });

  test("an NGO with no set reads version 0 and an empty list", async () => {
    assert.deepEqual((await call("GET", ngoOrg, ngoStaff)).json, {
      capabilityVersion: 0,
      codes: [],
    });
    assert.deepEqual(
      (await call("GET", ngoOrg, ngoStaff, { suffix: "/versions" })).json,
      { items: [] },
    );
  });

  test("FR-034: replace stores version 1 then 2, bumps the aggregate version and emits events with the full set", async () => {
    const v0 = await orgVersion(ngoOrg);
    const first = await call("PUT", ngoOrg, ngoAdmin, {
      body: {
        expectedVersion: 0,
        codes: ["COLD_STORAGE", "REFRIGERATED_TRANSPORT"],
      },
    });
    assert.equal(first.status, 200);
    assert.equal(first.json["capabilityVersion"], 1);
    assert.equal(first.json["aggregateVersion"], v0 + 1);
    const second = await call("PUT", ngoOrg, ngoAdmin, {
      body: { expectedVersion: 1, codes: ["DRY_GOODS"] },
    });
    assert.equal(second.status, 200);
    assert.equal(second.json["capabilityVersion"], 2);
    assert.equal(await orgVersion(ngoOrg), v0 + 2);

    const emitted = await events(ngoOrg);
    assert.equal(emitted.length, 2);
    assert.deepEqual(emitted[0], {
      organizationId: ngoOrg,
      aggregateVersion: v0 + 1,
      capabilityVersion: 1,
      codes: ["COLD_STORAGE", "REFRIGERATED_TRANSPORT"],
    });
    assert.deepEqual(emitted[1].codes, ["DRY_GOODS"]);
    assert.equal(emitted[1].capabilityVersion, 2);

    const current = await call("GET", ngoOrg, ngoStaff);
    assert.equal(current.json["capabilityVersion"], 2);
    assert.deepEqual(current.json["codes"], ["DRY_GOODS"]);

    const audit = await h.admin.query(
      "SELECT metadata FROM organization.audit_event WHERE actor = $1 AND action = 'capability.change' ORDER BY occurred_at",
      [ngoAdmin],
    );
    assert.equal(audit.rowCount, 2);
  });

  test("FR-037: prior versions are kept and listed oldest first", async () => {
    const r = await call("GET", ngoOrg, ngoStaff, { suffix: "/versions" });
    assert.equal(r.status, 200);
    const items = r.json["items"] as Array<Record<string, any>>;
    assert.deepEqual(
      items.map((i) => i["capabilityVersion"]),
      [1, 2],
    );
    assert.deepEqual(items[0]?.["codes"], [
      "COLD_STORAGE",
      "REFRIGERATED_TRANSPORT",
    ]);
    assert.deepEqual(items[1]?.["codes"], ["DRY_GOODS"]);
  });

  test("FR-034: a stale expectedVersion is 409 VERSION_CONFLICT and changes nothing", async () => {
    const before = await orgVersion(ngoOrg);
    for (const expectedVersion of [0, 1, 3]) {
      const r = await call("PUT", ngoOrg, ngoAdmin, {
        body: { expectedVersion, codes: ["OTHER"] },
      });
      assert.equal(r.status, 409, String(expectedVersion));
      assert.equal(code(r), "VERSION_CONFLICT");
    }
    assert.equal(await orgVersion(ngoOrg), before);
    assert.equal((await events(ngoOrg)).length, 2);
  });

  test("FR-036: malformed or duplicate codes and bad bodies are 400 VALIDATION_FAILED", async () => {
    for (const body of [
      { expectedVersion: 2, codes: ["lower_case"] },
      { expectedVersion: 2, codes: ["A", "A"] },
      { expectedVersion: 2 },
      { expectedVersion: "2", codes: [] },
    ]) {
      const r = await call("PUT", ngoOrg, ngoAdmin, { body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(code(r), "VALIDATION_FAILED");
    }
    assert.equal(
      (await call("GET", ngoOrg, ngoAdmin)).json["capabilityVersion"],
      2,
    );
  });

  test("an empty set can replace the current set", async () => {
    const r = await call("PUT", ngoOrg, ngoAdmin, {
      body: { expectedVersion: 2, codes: [] },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json["capabilityVersion"], 3);
    assert.deepEqual(r.json["codes"], []);
  });

  test("a non-admin member is 403 and a non-member is 404", async () => {
    const staff = await call("PUT", ngoOrg, ngoStaff, {
      body: { expectedVersion: 3, codes: ["A"] },
    });
    assert.equal(staff.status, 403);
    assert.equal(code(staff), "FORBIDDEN");
    assert.equal((await call("GET", ngoOrg, outsider)).status, 404);
    assert.equal(
      (await call("GET", ngoOrg, ngoAdmin)).json["capabilityVersion"],
      3,
    );
  });
});
