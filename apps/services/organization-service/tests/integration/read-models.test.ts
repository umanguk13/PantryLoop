import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  InMemoryServiceIdentityVerifier,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import {
  createReadModels,
  encodeSnapshotCursor,
} from "../../src/modules/organization/application/read-models.ts";
import { ORGANIZATION_SERVICE_AUDIENCE } from "../../src/modules/organization/presentation/middleware/internal-auth.middleware.ts";
import { createInternalRouter } from "../../src/modules/organization/presentation/routes/internal.router.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 13.1. FR-060 to FR-065, SEC-005, AC-010, AC-024 to AC-026, AC-035 through the real
// internal router, read models, unit of work, repositories and PostgreSQL/PostGIS.

const NOW = 5_000_000;
const MEMBERSHIP = "organization:read-membership";
const SNAPSHOT = "organization:read-snapshot";

describe("internal read models", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let server: Server;
  let base = "";
  const userA = randomUUID();
  const staff = randomUUID();
  const ngoAdmin = randomUUID();
  const stranger = randomUUID();
  const users = [userA, staff, ngoAdmin, stranger];
  let donorOrg = "";
  let ngoOrg = "";
  let staffMembershipId = "";

  before(async () => {
    h = await createHarness();
    const verifier = new InMemoryServiceIdentityVerifier(() => NOW);
    const issue = (token: string, audience: string, scopes: string[]) =>
      verifier.issue(token, {
        caller: "gateway",
        audience,
        scopes,
        expiresAt: NOW + 60_000,
      });
    issue("membership", ORGANIZATION_SERVICE_AUDIENCE, [MEMBERSHIP]);
    issue("snapshot", ORGANIZATION_SERVICE_AUDIENCE, [SNAPSHOT]);
    issue("wrong-aud", "inventory-service", [MEMBERSHIP, SNAPSHOT]);

    donorOrg = await h.newOrganization(userA, "DONOR");
    ngoOrg = await h.newOrganization(ngoAdmin, "NGO");
    const staffMembership = await h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        h.scopeFor(donorOrg, userA),
        staff,
        "DONOR_STAFF",
      ),
    );
    staffMembershipId = staffMembership.id;

    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createInternalRouter({
        verifier,
        readModels: createReadModels({ uow: h.uow }),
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
        "DELETE FROM organization.account_status WHERE user_id = ANY($1::text[])",
        [users],
      );
      for (const id of h.orgIds) {
        for (const table of ["service_area", "capability_version"]) {
          await h.admin.query(
            `DELETE FROM organization.${table} WHERE organization_id = $1`,
            [id],
          );
        }
      }
      await h.close();
    }
  });

  async function get(
    path: string,
    token?: string,
  ): Promise<{
    status: number;
    cacheControl: string | null;
    json: Record<string, unknown>;
  }> {
    const response = await fetch(`${base}${path}`, {
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    });
    return {
      status: response.status,
      cacheControl: response.headers.get("cache-control"),
      json: (await response.json()) as Record<string, unknown>,
    };
  }

  test("AC-024: membership snapshot lists exactly the ACTIVE memberships with organization status", async () => {
    const r = await get(
      `/internal/v1/users/${userA}/membership-snapshot`,
      "membership",
    );
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, "no-store");
    assert.deepEqual(r.json, {
      accountStatus: "ACTIVE",
      memberships: [
        {
          organizationId: donorOrg,
          organizationType: "DONOR",
          role: "DONOR_ADMIN",
          organizationStatus: "PENDING",
        },
      ],
      platformRoles: [],
    });
  });

  test("FR-061: a user with no account row and no memberships is ACTIVE with an empty list", async () => {
    const r = await get(
      `/internal/v1/users/${stranger}/membership-snapshot`,
      "membership",
    );
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, {
      accountStatus: "ACTIVE",
      memberships: [],
      platformRoles: [],
    });
  });

  test("AC-010: a removed membership is absent from the very next snapshot and check", async () => {
    const path = `/internal/v1/users/${staff}/membership-snapshot`;
    const before = await get(path, "membership");
    assert.equal((before.json["memberships"] as unknown[]).length, 1);
    const checkBefore = await get(
      `/internal/v1/organizations/${donorOrg}/memberships/${staff}`,
      "membership",
    );
    assert.deepEqual(checkBefore.json, {
      organizationId: donorOrg,
      userId: staff,
      active: true,
      role: "DONOR_STAFF",
      organizationStatus: "PENDING",
    });

    await h.uow.run(({ repositories }) =>
      repositories.memberships.remove(
        h.scopeFor(donorOrg, userA),
        staffMembershipId,
      ),
    );

    const after = await get(path, "membership");
    assert.deepEqual(after.json["memberships"], []);
    const checkAfter = await get(
      `/internal/v1/organizations/${donorOrg}/memberships/${staff}`,
      "membership",
    );
    assert.deepEqual(checkAfter.json, {
      organizationId: donorOrg,
      userId: staff,
      active: false,
      role: null,
      organizationStatus: "PENDING",
    });
  });

  test("AC-035: a disabled account reports DISABLED on the next snapshot, and enabling restores ACTIVE", async () => {
    const path = `/internal/v1/users/${userA}/membership-snapshot`;
    await h.uow.run(({ repositories }) =>
      repositories.accountStatus.disableForInternal(userA, "test", ngoAdmin),
    );
    assert.equal(
      (await get(path, "membership")).json["accountStatus"],
      "DISABLED",
    );
    await h.uow.run(({ repositories }) =>
      repositories.accountStatus.enableForInternal(userA),
    );
    assert.equal(
      (await get(path, "membership")).json["accountStatus"],
      "ACTIVE",
    );
  });

  test("FR-064: a check for an unknown organization is inactive with no status", async () => {
    const unknown = randomUUID();
    const r = await get(
      `/internal/v1/organizations/${unknown}/memberships/${userA}`,
      "membership",
    );
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, {
      organizationId: unknown,
      userId: userA,
      active: false,
      role: null,
      organizationStatus: null,
    });
  });

  test("AC-026: eligibility snapshot carries status, versions, capabilities, areas and caller membership, and no private data", async () => {
    const scope = h.scopeFor(ngoOrg, ngoAdmin);
    await h.uow.run(async ({ repositories }) => {
      await repositories.capabilities.appendVersion(scope, ["cold-storage"]);
      await repositories.capabilities.appendVersion(scope, [
        "cold-storage",
        "pickup-vehicle",
      ]);
      await repositories.serviceAreas.create(scope, {
        kind: "RADIUS",
        center: { lat: 12.97, lng: 77.59 },
        radiusMeters: 5000,
      });
      const inactive = await repositories.serviceAreas.create(scope, {
        kind: "RADIUS",
        center: { lat: 1.5, lng: 2.5 },
        radiusMeters: 100,
      });
      await repositories.serviceAreas.deactivate(scope, inactive);
      await repositories.serviceAreas.create(scope, {
        kind: "POLYGON",
        vertices: [
          { lat: 12.9, lng: 77.5 },
          { lat: 12.9, lng: 77.6 },
          { lat: 13.0, lng: 77.6 },
          { lat: 13.0, lng: 77.5 },
        ],
      });
      const org = await repositories.organizations.findByIdForInternal(ngoOrg);
      await repositories.organizations.updateStatusForInternal(
        ngoOrg,
        org?.aggregateVersion ?? 1,
        { status: "VERIFIED", statusBeforeSuspension: null },
      );
    });

    const r = await get(
      `/internal/v1/organizations/${ngoOrg}/eligibility-snapshot?userId=${ngoAdmin}`,
      "snapshot",
    );
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, "no-store");
    const json = r.json as Record<string, unknown> & {
      serviceAreas: Array<Record<string, unknown>>;
    };
    assert.deepEqual(Object.keys(json).sort(), [
      "aggregateVersion",
      "callerMembership",
      "capabilities",
      "capabilityVersion",
      "organizationId",
      "organizationType",
      "serviceAreas",
      "status",
    ]);
    assert.equal(json["organizationId"], ngoOrg);
    assert.equal(json["organizationType"], "NGO");
    assert.equal(json["status"], "VERIFIED");
    assert.equal(json["aggregateVersion"], 2);
    assert.equal(json["capabilityVersion"], 2);
    assert.deepEqual(json["capabilities"], ["cold-storage", "pickup-vehicle"]);
    assert.deepEqual(json["callerMembership"], {
      role: "NGO_ADMIN",
      status: "ACTIVE",
    });
    assert.equal(json.serviceAreas.length, 2);
    // Rows created in one transaction share created_at, so their order is by id: match by kind.
    const radius = json.serviceAreas.find((a) => a["kind"] === "RADIUS");
    const polygon = json.serviceAreas.find((a) => a["kind"] === "POLYGON");
    assert.equal(radius?.["radiusMeters"], 5000);
    assert.deepEqual(radius?.["center"], { lat: 12.97, lng: 77.59 });
    assert.equal((polygon?.["vertices"] as unknown[]).length, 4);
    // PRV-001: no legal name, display name, contact, address or member user ids.
    const text = JSON.stringify(json);
    for (const secret of [
      h.tag,
      ngoAdmin,
      "legal",
      "phone",
      "email",
      "address",
    ]) {
      assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), secret);
    }
  });

  test("FR-063: callerMembership is absent without userId and for a non-member", async () => {
    const without = await get(
      `/internal/v1/organizations/${ngoOrg}/eligibility-snapshot`,
      "snapshot",
    );
    assert.equal(without.status, 200);
    assert.ok(!("callerMembership" in without.json));
    const other = await get(
      `/internal/v1/organizations/${ngoOrg}/eligibility-snapshot?userId=${stranger}`,
      "snapshot",
    );
    assert.ok(!("callerMembership" in other.json));
  });

  test("eligibility snapshot: unknown organization is 404 and bad ids are 400", async () => {
    const missing = await get(
      `/internal/v1/organizations/${randomUUID()}/eligibility-snapshot`,
      "snapshot",
    );
    assert.equal(missing.status, 404);
    assert.equal((missing.json["error"] as { code: string }).code, "NOT_FOUND");
    for (const path of [
      "/internal/v1/organizations/not-a-uuid/eligibility-snapshot",
      `/internal/v1/organizations/${ngoOrg}/eligibility-snapshot?userId=x`,
      `/internal/v1/organizations/${ngoOrg}/eligibility-snapshot?userId=`,
      "/internal/v1/users/not-a-uuid/membership-snapshot",
    ]) {
      const token = path.includes("/users/") ? "membership" : "snapshot";
      const r = await get(path, token);
      assert.equal(r.status, 400, path);
    }
  });

  test("FR-065: bulk snapshots page in stable order with an opaque cursor, and an insert mid-walk neither skips nor repeats", async () => {
    const first = await h.admin.query(
      "SELECT created_at FROM organization.organization WHERE id = $1",
      [donorOrg],
    );
    const startedAt = (first.rows[0] as { created_at: Date }).created_at;
    const extra1 = await h.newOrganization(randomUUID(), "DONOR");
    const extra2 = await h.newOrganization(randomUUID(), "NGO");
    const initial = [donorOrg, ngoOrg, extra1, extra2];

    // Start just before this run's first organization so the walk covers only this run's rows.
    let cursor: string | null = encodeSnapshotCursor({
      createdAt: new Date(startedAt.getTime() - 1),
      id: "00000000-0000-4000-8000-000000000000",
    });
    const seen: string[] = [];
    let late = "";
    let pages = 0;
    while (cursor !== null) {
      const r = await get(
        `/internal/v1/organizations/snapshots?limit=2&cursor=${cursor}`,
        "snapshot",
      );
      assert.equal(r.status, 200);
      assert.equal(r.cacheControl, "no-store");
      const items = r.json["items"] as Array<{ organizationId: string }>;
      assert.ok(items.length <= 2);
      seen.push(...items.map((i) => i.organizationId));
      cursor = r.json["nextCursor"] as string | null;
      pages += 1;
      if (pages === 1) {
        late = await h.newOrganization(randomUUID(), "DONOR");
      }
      assert.ok(pages < 50, "walk did not terminate");
    }
    assert.equal(new Set(seen).size, seen.length, "no duplicates");
    for (const id of [...initial, late]) {
      assert.ok(seen.includes(id), `missing ${id}`);
    }
    const mine = seen.filter((id) => [...initial, late].includes(id));
    assert.deepEqual(mine.slice(0, 4), initial, "creation order is kept");
    assert.equal(mine[4], late);

    // Same request twice gives the same page.
    const again = await get(
      `/internal/v1/organizations/snapshots?limit=2`,
      "snapshot",
    );
    const twice = await get(
      `/internal/v1/organizations/snapshots?limit=2`,
      "snapshot",
    );
    assert.deepEqual(again.json, twice.json);
  });

  test("bulk snapshots: bad cursor and bad limit are 400", async () => {
    for (const query of [
      "cursor=garbage!",
      "cursor=e30",
      "limit=0",
      "limit=201",
      "limit=abc",
      "limit=1&limit=2",
      "cursor=",
    ]) {
      const r = await get(
        `/internal/v1/organizations/snapshots?${query}`,
        "snapshot",
      );
      assert.equal(r.status, 400, query);
      assert.equal(
        (r.json["error"] as { code: string }).code,
        "VALIDATION_FAILED",
      );
    }
  });

  test("AC-025, SEC-005: missing, user, wrong-audience and wrong-scope tokens are rejected on every route and return no data", async () => {
    const routes: Array<[string, string, string]> = [
      [
        `/internal/v1/users/${userA}/membership-snapshot`,
        MEMBERSHIP,
        "snapshot",
      ],
      [
        `/internal/v1/organizations/${donorOrg}/memberships/${userA}`,
        MEMBERSHIP,
        "snapshot",
      ],
      [
        `/internal/v1/organizations/${ngoOrg}/eligibility-snapshot`,
        SNAPSHOT,
        "membership",
      ],
      ["/internal/v1/organizations/snapshots", SNAPSHOT, "membership"],
    ];
    for (const [path, , wrongScopeToken] of routes) {
      const none = await get(path);
      assert.equal(none.status, 401, `${path} no token`);
      const user = await get(path, "eyJhbGciOiJSUzI1NiJ9.user.token");
      assert.equal(user.status, 401, `${path} user token`);
      const aud = await get(path, "wrong-aud");
      assert.equal(aud.status, 403, `${path} wrong audience`);
      const scope = await get(path, wrongScopeToken);
      assert.equal(scope.status, 403, `${path} wrong scope`);
      for (const r of [none, user, aud, scope]) {
        const text = JSON.stringify(r.json);
        assert.ok(
          !text.includes("memberships") || r.json["error"] !== undefined,
        );
        assert.ok(!("items" in r.json) && !("accountStatus" in r.json));
      }
    }
  });
});
