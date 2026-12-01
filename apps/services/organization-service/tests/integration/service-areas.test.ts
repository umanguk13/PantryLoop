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
import { createManageServiceAreas } from "../../src/modules/organization/application/manage-service-areas.ts";
import type { OrganizationPolicyConfig } from "../../src/modules/organization/infrastructure/policy/policy-config.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createServiceAreasRouter } from "../../src/modules/organization/presentation/routes/service-areas.router.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 8.1. FR-030 to FR-033 through the real router, unit of work, repositories, audit and
// outbox writers and PostGIS. The policy values below are TEST-ONLY (OD-08 is unset by the Product
// Owner); the first test proves the unset state fails closed.

const TEST_POLICY: OrganizationPolicyConfig = {
  serviceAreaMaxRadiusMeters: 10_000,
  serviceAreaMaxVertices: 6,
  serviceAreaMaxPerOrganization: 3,
};

const CIRCLE = {
  kind: "RADIUS",
  center: { lat: 12.97, lng: 77.59 },
  radiusMeters: 2_000,
};
const SQUARE = {
  kind: "POLYGON",
  vertices: [
    { lat: 13.0, lng: 77.5 },
    { lat: 13.0, lng: 77.6 },
    { lat: 13.1, lng: 77.6 },
    { lat: 13.1, lng: 77.5 },
  ],
};
const BOWTIE = {
  kind: "POLYGON",
  vertices: [
    { lat: 0, lng: 0 },
    { lat: 1, lng: 1 },
    { lat: 0, lng: 1 },
    { lat: 1, lng: 0 },
  ],
};

describe("service areas", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let policy: OrganizationPolicyConfig = {};
  const ngoAdmin = randomUUID();
  const ngoStaff = randomUUID();
  const donorAdmin = randomUUID();
  const dpAdmin = randomUUID();
  const otherAdmin = randomUUID();
  const outsider = randomUUID();
  const users = [ngoAdmin, ngoStaff, donorAdmin, dpAdmin, otherAdmin, outsider];
  let ngoOrg = "";
  let otherNgoOrg = "";
  let donorOrg = "";
  let dpOrg = "";

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    ngoOrg = await h.newOrganization(ngoAdmin, "NGO");
    otherNgoOrg = await h.newOrganization(otherAdmin, "NGO");
    donorOrg = await h.newOrganization(donorAdmin, "DONOR");
    const dp = await h.uow.run(({ repositories }) =>
      repositories.organizations.createWithFirstAdmin({
        organizationType: "DELIVERY_PARTNER",
        displayName: `Display ${h.tag}`,
        legalName: `Legal ${h.tag}`,
        creatorUserId: dpAdmin,
        creatorRole: "DELIVERY_ADMIN",
      }),
    );
    dpOrg = dp.id;
    h.orgIds.push(dpOrg);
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
      createServiceAreasRouter({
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
        manageServiceAreas: createManageServiceAreas({
          uow: h.uow,
          policy: () => policy,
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
      "DELETE FROM organization.service_area WHERE organization_id = ANY($1::uuid[])",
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
    method: "GET" | "POST" | "PUT" | "DELETE",
    org: string,
    sub: string,
    options: { areaId?: string; body?: unknown } = {},
  ): Promise<{ status: number; json: Record<string, any> }> {
    const token = await provider.issueToken({ sub });
    const path = `/api/v1/organizations/${org}/service-areas${options.areaId ? `/${options.areaId}` : ""}`;
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
    return {
      status: response.status,
      json: (await response.json()) as Record<string, any>,
    };
  }
  const code = (r: { json: Record<string, any> }) =>
    r.json["error"]?.code as string;
  const version = async (org: string) =>
    (
      await h.admin.query(
        "SELECT aggregate_version FROM organization.organization WHERE id = $1",
        [org],
      )
    ).rows[0]?.["aggregate_version"] as number;
  const changedEvents = async (org: string) =>
    (
      await h.admin.query(
        "SELECT payload FROM organization.outbox WHERE event_type = 'OrganizationServiceAreaChanged' AND payload->'payload'->>'organizationId' = $1 ORDER BY (payload->'payload'->>'aggregateVersion')::int",
        [org],
      )
    ).rows.map(
      (row) =>
        (row["payload"] as { payload: unknown }).payload as {
          aggregateVersion: number;
          activeServiceAreaIds: string[];
        },
    );

  test("FR-033: unset limits return 503 POLICY_NOT_CONFIGURED and change nothing", async () => {
    policy = {};
    const before = await version(ngoOrg);
    for (const r of [
      await call("POST", ngoOrg, ngoAdmin, { body: CIRCLE }),
      await call("PUT", ngoOrg, ngoAdmin, {
        areaId: randomUUID(),
        body: CIRCLE,
      }),
      await call("DELETE", ngoOrg, ngoAdmin, { areaId: randomUUID() }),
    ]) {
      assert.equal(r.status, 503);
      assert.equal(code(r), "POLICY_NOT_CONFIGURED");
    }
    assert.equal(await version(ngoOrg), before);
    assert.deepEqual(await changedEvents(ngoOrg), []);
    // Listing is a read and is not gated by policy.
    assert.deepEqual((await call("GET", ngoOrg, ngoAdmin)).json, { items: [] });
  });

  test("FR-031: a DONOR admin is rejected with 422 ORGANIZATION_TYPE_NOT_ALLOWED", async () => {
    policy = TEST_POLICY;
    const r = await call("POST", donorOrg, donorAdmin, { body: CIRCLE });
    assert.equal(r.status, 422);
    assert.equal(code(r), "ORGANIZATION_TYPE_NOT_ALLOWED");
    const count = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.service_area WHERE organization_id = $1",
      [donorOrg],
    );
    assert.equal(count.rows[0]?.["n"], 0);
  });

  test("FR-030: create radius and polygon, geometry round-trips, event carries the full active set", async () => {
    policy = TEST_POLICY;
    const v0 = await version(ngoOrg);
    const circle = await call("POST", ngoOrg, ngoAdmin, { body: CIRCLE });
    assert.equal(circle.status, 201);
    assert.equal(circle.json["aggregateVersion"], v0 + 1);
    const polygon = await call("POST", ngoOrg, ngoAdmin, { body: SQUARE });
    assert.equal(polygon.status, 201);
    assert.equal(polygon.json["aggregateVersion"], v0 + 2);
    assert.equal(await version(ngoOrg), v0 + 2);

    const events = await changedEvents(ngoOrg);
    assert.equal(events.length, 2);
    assert.deepEqual(events[0]?.activeServiceAreaIds, [
      circle.json["serviceAreaId"],
    ]);
    assert.deepEqual(
      new Set(events[1]?.activeServiceAreaIds),
      new Set([circle.json["serviceAreaId"], polygon.json["serviceAreaId"]]),
    );
    assert.equal(events[1]?.aggregateVersion, v0 + 2);

    const list = await call("GET", ngoOrg, ngoStaff);
    assert.equal(list.status, 200);
    const items = list.json["items"] as Array<Record<string, any>>;
    assert.equal(items.length, 2);
    const radius = items.find((i) => i["kind"] === "RADIUS");
    assert.deepEqual(radius?.["center"], CIRCLE.center);
    assert.equal(radius?.["radiusMeters"], 2_000);
    const poly = items.find((i) => i["kind"] === "POLYGON");
    assert.deepEqual(
      new Set(poly?.["vertices"].map((p: any) => `${p.lat},${p.lng}`)),
      new Set(SQUARE.vertices.map((p) => `${p.lat},${p.lng}`)),
    );

    const audit = await h.admin.query(
      "SELECT outcome, metadata FROM organization.audit_event WHERE actor = $1 AND action = 'service_area.change'",
      [ngoAdmin],
    );
    assert.equal(audit.rowCount, 2);
    assert.ok(
      audit.rows.every(
        (row) =>
          (row["metadata"] as { changeKind?: string }).changeKind === "CREATED",
      ),
    );
  });

  test("FR-032: self-intersecting and out-of-limit geometry is 400 VALIDATION_FAILED and changes nothing", async () => {
    policy = TEST_POLICY;
    const before = await version(ngoOrg);
    const tooManyVertices = {
      kind: "POLYGON",
      vertices: Array.from({ length: 7 }, (_, i) => ({
        lat: Math.sin((i / 7) * 2 * Math.PI),
        lng: Math.cos((i / 7) * 2 * Math.PI),
      })),
    };
    for (const body of [
      BOWTIE,
      { ...CIRCLE, radiusMeters: 10_001 },
      { ...CIRCLE, center: { lat: 91, lng: 0 } },
      tooManyVertices,
      { kind: "CIRCLE" },
    ]) {
      const r = await call("POST", ngoOrg, ngoAdmin, { body });
      assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
      assert.equal(code(r), "VALIDATION_FAILED");
    }
    assert.equal(await version(ngoOrg), before);
  });

  test("FR-033: the per-organization maximum is enforced", async () => {
    policy = TEST_POLICY; // max 3, two exist
    const third = await call("POST", ngoOrg, ngoAdmin, {
      body: { ...CIRCLE, radiusMeters: 100 },
    });
    assert.equal(third.status, 201);
    const fourth = await call("POST", ngoOrg, ngoAdmin, {
      body: { ...CIRCLE, radiusMeters: 200 },
    });
    assert.equal(fourth.status, 400);
    assert.equal(code(fourth), "VALIDATION_FAILED");
    // Update replaces, so it is allowed at the maximum.
    const swap = await call("PUT", ngoOrg, ngoAdmin, {
      areaId: third.json["serviceAreaId"],
      body: { ...CIRCLE, radiusMeters: 300 },
    });
    assert.equal(swap.status, 200);
    const removed = await call("DELETE", ngoOrg, ngoAdmin, {
      areaId: swap.json["serviceAreaId"],
    });
    assert.equal(removed.status, 200);
  });

  test("FR-030: update replaces the geometry, remove drops it; each event carries the full active set", async () => {
    policy = TEST_POLICY;
    const before = (await call("GET", ngoOrg, ngoAdmin)).json["items"] as Array<
      Record<string, any>
    >;
    const poly = before.find((i) => i["kind"] === "POLYGON");
    assert.ok(poly);
    const v0 = await version(ngoOrg);
    const moved = await call("PUT", ngoOrg, ngoAdmin, {
      areaId: poly["id"],
      body: { kind: "RADIUS", center: { lat: 1, lng: 2 }, radiusMeters: 750 },
    });
    assert.equal(moved.status, 200);
    assert.equal(moved.json["aggregateVersion"], v0 + 1);
    const newId = moved.json["serviceAreaId"] as string;
    assert.notEqual(newId, poly["id"]);
    assert.ok(!moved.json["activeServiceAreaIds"].includes(poly["id"]));
    assert.ok(moved.json["activeServiceAreaIds"].includes(newId));

    const gone = await call("DELETE", ngoOrg, ngoAdmin, { areaId: newId });
    assert.equal(gone.status, 200);
    assert.equal(gone.json["aggregateVersion"], v0 + 2);
    assert.ok(!gone.json["activeServiceAreaIds"].includes(newId));
    const events = await changedEvents(ngoOrg);
    assert.deepEqual(
      events.at(-1)?.activeServiceAreaIds,
      gone.json["activeServiceAreaIds"],
    );
    // The row is kept as inactive history.
    const row = await h.admin.query(
      "SELECT active FROM organization.service_area WHERE id = $1",
      [newId],
    );
    assert.deepEqual(row.rows, [{ active: false }]);
    // A second remove, or update of an inactive area, is 404.
    assert.equal(
      (await call("DELETE", ngoOrg, ngoAdmin, { areaId: newId })).status,
      404,
    );
    assert.equal(
      (await call("PUT", ngoOrg, ngoAdmin, { areaId: newId, body: CIRCLE }))
        .status,
      404,
    );
  });

  test("DELIVERY_PARTNER admins can manage service areas", async () => {
    policy = TEST_POLICY;
    const r = await call("POST", dpOrg, dpAdmin, { body: CIRCLE });
    assert.equal(r.status, 201);
    assert.equal((await call("GET", dpOrg, dpAdmin)).json["items"].length, 1);
  });

  test("a non-admin member is 403, a non-member is 404, and another tenant's area cannot be touched", async () => {
    policy = TEST_POLICY;
    const staff = await call("POST", ngoOrg, ngoStaff, { body: CIRCLE });
    assert.equal(staff.status, 403);
    assert.equal(code(staff), "FORBIDDEN");
    const outside = await call("GET", ngoOrg, outsider);
    assert.equal(outside.status, 404);

    const mine = await call("POST", otherNgoOrg, otherAdmin, { body: CIRCLE });
    assert.equal(mine.status, 201);
    const areaId = mine.json["serviceAreaId"] as string;
    // ngoAdmin is not a member of otherNgoOrg.
    assert.equal(
      (await call("DELETE", otherNgoOrg, ngoAdmin, { areaId })).status,
      404,
    );
    // ngoAdmin names its own org with the other org's area id: not found, area untouched.
    assert.equal(
      (await call("DELETE", ngoOrg, ngoAdmin, { areaId })).status,
      404,
    );
    const still = await h.admin.query(
      "SELECT active FROM organization.service_area WHERE id = $1",
      [areaId],
    );
    assert.deepEqual(still.rows, [{ active: true }]);
  });

  test("a malformed service area id is 404", async () => {
    policy = TEST_POLICY;
    const r = await call("DELETE", ngoOrg, ngoAdmin, { areaId: "not-a-uuid" });
    assert.equal(r.status, 404);
  });
});
