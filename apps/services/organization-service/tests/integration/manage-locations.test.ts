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
import { createManageLocations } from "../../src/modules/organization/application/manage-locations.ts";
import { createManageStorefrontDesignation } from "../../src/modules/organization/application/manage-storefront-designation.ts";
import { approximateCoordinates } from "../../src/modules/organization/domain/location-approximation.ts";
import type { OrganizationPolicyConfig } from "../../src/modules/organization/infrastructure/policy/policy-config.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createLocationsRouter } from "../../src/modules/organization/presentation/routes/locations.router.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 7.4. FR-020 to FR-027, PRV-003, AC-027, AC-028 through the real router, tenant
// resolver, unit of work, repositories and audit writer on the local PostGIS container.
// OD-10 and OD-11 are unset in the product. The values below are TEST-ONLY configuration.

const TEST_PRECISION_METERS = 500;
const PURPOSE = "STOREFRONT_ADDRESS_PUBLIC_DESIGNATION";

interface Json {
  locationId?: string;
  designated?: boolean;
  items?: Record<string, unknown>[];
  exactAddress?: string;
  exactLat?: number;
  exactLng?: number;
  error?: { code: string };
  [key: string]: unknown;
}

describe("locations and storefront designation", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let policy: OrganizationPolicyConfig = {};
  const admin = randomUUID();
  const staff = randomUUID();
  const outsider = randomUUID();
  let orgA = "";
  let orgB = "";

  const configured: OrganizationPolicyConfig = {
    publicCoordinatePrecisionMeters: TEST_PRECISION_METERS,
    consentPolicyVersions: { [PURPOSE]: "test-consent-v1" },
  };

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    orgA = await h.newOrganization(admin);
    orgB = await h.newOrganization(outsider);
    await h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        h.scopeFor(orgA, admin),
        staff,
        "DONOR_STAFF",
      ),
    );
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createLocationsRouter({
        auth: {
          authProvider: provider,
          accounts: { findForInternal: () => Promise.resolve(null) },
        },
        memberships: {
          findActiveMembership: async (organizationId, userId) => {
            const m = await h.prisma.membership.findFirst({
              where: { organizationId, userId, status: "ACTIVE" },
              select: {
                role: true,
                organization: { select: { status: true } },
              },
            });
            return m === null
              ? null
              : { role: m.role, organizationStatus: m.organization.status };
          },
        },
        denialAudit: createDenialAuditRecorder(h.uow),
        manageLocations: createManageLocations({
          uow: h.uow,
          policy: () => policy,
        }),
        manageStorefront: createManageStorefrontDesignation({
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
    if (h !== undefined) {
      for (const id of h.orgIds) {
        await h.admin.query(
          `DELETE FROM organization.storefront_designation WHERE location_id IN
             (SELECT id FROM organization.location WHERE organization_id = $1)`,
          [id],
        );
        for (const table of ["location_public", "location_private"]) {
          await h.admin.query(
            `DELETE FROM organization.${table} WHERE organization_id = $1`,
            [id],
          );
        }
        await h.admin.query(
          "DELETE FROM organization.location WHERE organization_id = $1",
          [id],
        );
        await h.admin.query(
          "DELETE FROM organization.consent_record WHERE organization_id = $1",
          [id],
        );
      }
      await h.admin.query(
        "DELETE FROM organization.membership WHERE user_id = $1",
        [staff],
      );
      for (const actor of [admin, staff, outsider]) {
        await h.admin.query(
          "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = $1",
          [actor],
        );
        await h.admin.query(
          "DELETE FROM organization.audit_event WHERE actor = $1",
          [actor],
        );
      }
    }
    await h?.close();
  });

  async function call(
    user: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: Json; cache: string | null }> {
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
      cache: response.headers.get("cache-control"),
    };
  }

  const locs = (org: string) => `/api/v1/organizations/${org}/locations`;
  const body = {
    exactAddress: "Secretstrasse 7, 10115 Berlin",
    exactLat: 52.520008,
    exactLng: 13.404954,
    publicLabel: "Main site",
  };

  const count = async (sql: string, values: unknown[]): Promise<number> =>
    (await h.admin.query(sql, values)).rows[0]?.["n"] as number;

  test("FR-022 / AC-023: unset precision gives 503 POLICY_NOT_CONFIGURED and writes nothing", async () => {
    policy = {};
    const before = await count(
      "SELECT count(*)::int AS n FROM organization.location WHERE organization_id = $1",
      [orgA],
    );
    const r = await call(admin, "POST", locs(orgA), body);
    assert.equal(r.status, 503);
    assert.equal(r.json.error?.code, "POLICY_NOT_CONFIGURED");
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.location WHERE organization_id = $1",
        [orgA],
      ),
      before,
    );
  });

  test("FR-020, FR-021, FR-023, AC-027: create stores separate rows, public read has no exact data, private read is admin only and no-store", async () => {
    policy = configured;
    const created = await call(admin, "POST", locs(orgA), body);
    assert.equal(created.status, 201);
    assert.deepEqual(Object.keys(created.json), ["locationId"]);
    const id = created.json.locationId as string;

    // Separate tables, derived approximation from the domain function.
    const pub = await h.admin.query(
      "SELECT approx_lat, approx_lng, public_label, storefront_address FROM organization.location_public WHERE location_id = $1",
      [id],
    );
    const priv = await h.admin.query(
      "SELECT exact_address, exact_lat, exact_lng FROM organization.location_private WHERE location_id = $1",
      [id],
    );
    assert.equal(pub.rowCount, 1);
    assert.equal(priv.rowCount, 1);
    const expected = approximateCoordinates(
      { lat: body.exactLat, lng: body.exactLng },
      TEST_PRECISION_METERS,
    );
    assert.equal(pub.rows[0]?.["approx_lat"], expected.lat);
    assert.equal(pub.rows[0]?.["approx_lng"], expected.lng);
    assert.notEqual(pub.rows[0]?.["approx_lat"], body.exactLat);
    assert.equal(priv.rows[0]?.["exact_address"], body.exactAddress);
    assert.equal(pub.rows[0]?.["storefront_address"], null);

    // Public shape for a staff member: no exact address or coordinates anywhere.
    const publicRead = await call(staff, "GET", locs(orgA));
    assert.equal(publicRead.status, 200);
    const publicText = JSON.stringify(publicRead.json);
    assert.ok(!publicText.includes("Secretstrasse"));
    assert.ok(!publicText.includes("52.520008"));
    assert.ok(!publicText.includes("13.404954"));
    assert.ok(!publicText.includes("exact"));
    assert.equal(publicRead.json.items?.[0]?.["approxLat"], expected.lat);

    // Private shape: staff forbidden, admin gets exact fields only, with no-store.
    const forStaff = await call(staff, "GET", `${locs(orgA)}/${id}/private`);
    assert.equal(forStaff.status, 403);
    assert.ok(!JSON.stringify(forStaff.json).includes("Secretstrasse"));
    const forAdmin = await call(admin, "GET", `${locs(orgA)}/${id}/private`);
    assert.equal(forAdmin.status, 200);
    assert.equal(forAdmin.cache, "no-store");
    assert.equal(forAdmin.json.exactAddress, body.exactAddress);
    assert.deepEqual(Object.keys(forAdmin.json).sort(), [
      "exactAddress",
      "exactLat",
      "exactLng",
      "locationId",
    ]);

    // Audit carries only ids, never address or coordinates.
    const audit = await h.admin.query(
      "SELECT metadata FROM organization.audit_event WHERE actor = $1 AND action = 'location.change'",
      [admin],
    );
    assert.ok((audit.rowCount ?? 0) >= 1);
    const auditText = JSON.stringify(audit.rows);
    assert.ok(!auditText.includes("Secretstrasse"));
    assert.ok(!auditText.includes("52.52"));
  });

  test("update re-derives the approximation and rejects non-admin and invalid bodies", async () => {
    policy = configured;
    const id = (await call(admin, "POST", locs(orgA), body)).json
      .locationId as string;
    const moved = { ...body, exactLat: 48.137154, exactLng: 11.576124 };
    const ok = await call(admin, "PUT", `${locs(orgA)}/${id}`, moved);
    assert.equal(ok.status, 200);
    const pub = await h.admin.query(
      "SELECT approx_lat, approx_lng FROM organization.location_public WHERE location_id = $1",
      [id],
    );
    const expected = approximateCoordinates(
      { lat: moved.exactLat, lng: moved.exactLng },
      TEST_PRECISION_METERS,
    );
    assert.equal(pub.rows[0]?.["approx_lat"], expected.lat);
    assert.equal(pub.rows[0]?.["approx_lng"], expected.lng);

    assert.equal(
      (await call(staff, "PUT", `${locs(orgA)}/${id}`, moved)).status,
      403,
    );
    const bad = await call(admin, "PUT", `${locs(orgA)}/${id}`, {
      ...moved,
      exactLat: 999,
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error?.code, "VALIDATION_FAILED");

    // Unset precision blocks updates too.
    policy = {};
    const blocked = await call(admin, "PUT", `${locs(orgA)}/${id}`, moved);
    assert.equal(blocked.status, 503);
    assert.equal(blocked.json.error?.code, "POLICY_NOT_CONFIGURED");
    policy = configured;
  });

  test("AC-028 / FR-024..FR-026: designation stores a consent record; no consent or unset policy writes nothing; revoke records history", async () => {
    policy = configured;
    const id = (await call(admin, "POST", locs(orgA), body)).json
      .locationId as string;
    const path = `${locs(orgA)}/${id}/storefront-designation`;
    const consents = () =>
      count(
        "SELECT count(*)::int AS n FROM organization.consent_record WHERE organization_id = $1",
        [orgA],
      );
    const c0 = await consents();

    // No consent confirmation.
    for (const payload of [undefined, {}, { consent: false }]) {
      const r = await call(admin, "PUT", path, payload);
      assert.equal(r.status, 422);
      assert.equal(r.json.error?.code, "CONSENT_REQUIRED");
    }
    // Consent policy version unset.
    policy = { publicCoordinatePrecisionMeters: TEST_PRECISION_METERS };
    const unset = await call(admin, "PUT", path, { consent: true });
    assert.equal(unset.status, 503);
    assert.equal(unset.json.error?.code, "POLICY_NOT_CONFIGURED");
    policy = configured;
    assert.equal(await consents(), c0);
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.storefront_designation WHERE location_id = $1",
        [id],
      ),
      0,
    );

    // Staff cannot designate.
    assert.equal(
      (await call(staff, "PUT", path, { consent: true })).status,
      403,
    );

    // Grant.
    const granted = await call(admin, "PUT", path, { consent: true });
    assert.equal(granted.status, 200);
    assert.deepEqual(granted.json, { locationId: id, designated: true });
    const rec = await h.admin.query(
      "SELECT user_id, purpose, policy_version, action, occurred_at FROM organization.consent_record WHERE organization_id = $1 ORDER BY occurred_at",
      [orgA],
    );
    assert.equal(rec.rowCount, c0 + 1);
    const last = rec.rows[rec.rows.length - 1] as Record<string, unknown>;
    assert.equal(last["user_id"], admin);
    assert.equal(last["purpose"], PURPOSE);
    assert.equal(last["policy_version"], "test-consent-v1");
    assert.equal(last["action"], "GRANTED");
    assert.ok(last["occurred_at"] instanceof Date);

    // Public shape now shows the storefront address (consented), still no exact coordinates.
    const listed = await call(staff, "GET", locs(orgA));
    const mine = listed.json.items?.find((i) => i["locationId"] === id);
    assert.equal(mine?.["storefrontAddress"], body.exactAddress);
    assert.ok(!("exactLat" in (mine ?? {})));

    // Changing the address under an active designation is refused.
    const changed = await call(admin, "PUT", `${locs(orgA)}/${id}`, {
      ...body,
      exactAddress: "Elsewhere 1",
    });
    assert.equal(changed.status, 409);

    // Audit: grant carries id and policy version only.
    const audit = await h.admin.query(
      "SELECT metadata FROM organization.audit_event WHERE actor = $1 AND action = 'storefront.grant'",
      [admin],
    );
    assert.ok((audit.rowCount ?? 0) >= 1);
    assert.ok(!JSON.stringify(audit.rows).includes("Secretstrasse"));

    // Revoke works even when the consent policy is unset, and records history.
    policy = {};
    const revoked = await call(admin, "DELETE", path);
    assert.equal(revoked.status, 200);
    assert.deepEqual(revoked.json, { locationId: id, designated: false });
    policy = configured;
    const after = await call(staff, "GET", locs(orgA));
    assert.equal(
      after.json.items?.find((i) => i["locationId"] === id)?.[
        "storefrontAddress"
      ],
      null,
    );
    const history = await h.admin.query(
      "SELECT action, policy_version FROM organization.consent_record WHERE organization_id = $1 AND purpose = $2 ORDER BY occurred_at, id",
      [orgA, PURPOSE],
    );
    const actions = history.rows.map((r) => r["action"]);
    assert.deepEqual(actions.slice(-2).sort(), ["GRANTED", "REVOKED"]);
    assert.equal(
      history.rows[history.rows.length - 1]?.["policy_version"],
      "test-consent-v1",
    );

    // Second revoke is a no-op: no new consent record.
    const n = await consents();
    const again = await call(admin, "DELETE", path);
    assert.equal(again.status, 200);
    assert.equal(again.json.designated, false);
    assert.equal(await consents(), n);
  });

  test("FR-027: designation does not read or write any other consent purpose", async () => {
    policy = configured;
    const id = (await call(admin, "POST", locs(orgA), body)).json
      .locationId as string;
    await call(admin, "PUT", `${locs(orgA)}/${id}/storefront-designation`, {
      consent: true,
    });
    const other = await count(
      "SELECT count(*)::int AS n FROM organization.consent_record WHERE organization_id = $1 AND purpose <> $2",
      [orgA, PURPOSE],
    );
    assert.equal(other, 0);
  });

  test("AC-006: another tenant's organization and location ids are 404 with DENIED audit and nothing changes", async () => {
    policy = configured;
    const bId = (await call(outsider, "POST", locs(orgB), body)).json
      .locationId as string;
    assert.equal((await call(admin, "GET", locs(orgB))).status, 404);
    const before = await count(
      "SELECT count(*)::int AS n FROM organization.consent_record WHERE organization_id = $1",
      [orgB],
    );
    for (const [method, path, payload] of [
      ["GET", `${locs(orgA)}/${bId}/private`, undefined],
      ["PUT", `${locs(orgA)}/${bId}`, body],
      ["PUT", `${locs(orgA)}/${bId}/storefront-designation`, { consent: true }],
      ["DELETE", `${locs(orgA)}/${bId}/storefront-designation`, undefined],
    ] as const) {
      const r = await call(admin, method, path, payload);
      assert.equal(r.status, 404, `${method} ${path}`);
      assert.equal(r.json.error?.code, "NOT_FOUND");
    }
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.consent_record WHERE organization_id = $1",
        [orgB],
      ),
      before,
    );
    const denied = await count(
      "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1 AND outcome = 'DENIED'",
      [admin],
    );
    assert.ok(denied >= 5);
    // B's private data is untouched.
    const still = await call(outsider, "GET", `${locs(orgB)}/${bId}/private`);
    assert.equal(still.json.exactAddress, body.exactAddress);
  });
});
