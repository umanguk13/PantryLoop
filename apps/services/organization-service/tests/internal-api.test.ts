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
} from "../src/modules/organization/application/read-models.ts";
import { ORGANIZATION_SERVICE_AUDIENCE } from "../src/modules/organization/presentation/middleware/internal-auth.middleware.ts";
import { createInternalRouter } from "../src/modules/organization/presentation/routes/internal.router.ts";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";

// PL-003 task 13.3. Consolidated tests of the membership and snapshot /internal/v1 routes (the
// private-location route of task 13.2, ADR-0002 Accepted, is covered by private-location.test.ts). AC-010, AC-024 to AC-026, AC-035, SEC-005, PRV-001.

const NOW = 7_000_000;
const MEMBERSHIP = "organization:read-membership";
const SNAPSHOT = "organization:read-snapshot";

describe("internal API (all routes)", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let server: Server;
  let base = "";
  const admin = randomUUID();
  const staff = randomUUID();
  const users = [admin, staff];
  let org = "";
  let staffMembershipId = "";

  before(async () => {
    h = await createHarness();
    const verifier = new InMemoryServiceIdentityVerifier(() => NOW);
    const issue = (token: string, audience: string, scopes: string[]) =>
      verifier.issue(token, {
        caller: "reservation-service",
        audience,
        scopes,
        expiresAt: NOW + 60_000,
      });
    issue("membership", ORGANIZATION_SERVICE_AUDIENCE, [MEMBERSHIP]);
    issue("snapshot", ORGANIZATION_SERVICE_AUDIENCE, [SNAPSHOT]);
    issue("both", ORGANIZATION_SERVICE_AUDIENCE, [MEMBERSHIP, SNAPSHOT]);
    issue("wrong-aud", "inventory-service", [MEMBERSHIP, SNAPSHOT]);
    verifier.issue("expired", {
      caller: "reservation-service",
      audience: ORGANIZATION_SERVICE_AUDIENCE,
      scopes: [MEMBERSHIP, SNAPSHOT],
      expiresAt: NOW - 1,
    });

    org = await h.newOrganization(admin, "NGO");
    const m = await h.uow.run(({ repositories }) =>
      repositories.memberships.add(h.scopeFor(org, admin), staff, "NGO_STAFF"),
    );
    staffMembershipId = m.id;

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

  const routes = (): Array<{ path: string; scope: string; wrong: string }> => [
    {
      path: `/internal/v1/users/${admin}/membership-snapshot`,
      scope: MEMBERSHIP,
      wrong: "snapshot",
    },
    {
      path: `/internal/v1/organizations/${org}/memberships/${admin}`,
      scope: MEMBERSHIP,
      wrong: "snapshot",
    },
    {
      path: `/internal/v1/organizations/${org}/eligibility-snapshot`,
      scope: SNAPSHOT,
      wrong: "membership",
    },
    {
      path: "/internal/v1/organizations/snapshots?limit=1",
      scope: SNAPSHOT,
      wrong: "membership",
    },
  ];

  test("SEC-005: every route accepts a correctly scoped service token and answers no-store", async () => {
    for (const r of routes()) {
      const ok = await get(
        r.path,
        r.scope === MEMBERSHIP ? "membership" : "snapshot",
      );
      assert.equal(ok.status, 200, r.path);
      assert.equal(ok.cacheControl, "no-store", r.path);
      const both = await get(r.path, "both");
      assert.equal(both.status, 200, r.path);
    }
  });

  test("SEC-005: missing, user-only, expired, wrong-audience and wrong-scope tokens are rejected on every route with no data", async () => {
    for (const r of routes()) {
      const cases: Array<[string, number, string | undefined]> = [
        ["no token", 401, undefined],
        ["user token only", 401, "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1In0.sig"],
        ["expired", 401, "expired"],
        ["wrong audience", 403, "wrong-aud"],
        ["wrong scope", 403, r.wrong],
      ];
      for (const [label, status, token] of cases) {
        const res = await get(r.path, token);
        assert.equal(res.status, status, `${r.path} ${label}`);
        for (const key of ["items", "memberships", "accountStatus", "status"]) {
          assert.ok(!(key in res.json), `${r.path} ${label} leaked ${key}`);
        }
      }
    }
  });

  test("AC-024: membership snapshot lists exactly the ACTIVE memberships", async () => {
    const r = await get(
      `/internal/v1/users/${admin}/membership-snapshot`,
      "membership",
    );
    assert.deepEqual(r.json, {
      accountStatus: "ACTIVE",
      memberships: [
        {
          organizationId: org,
          organizationType: "NGO",
          role: "NGO_ADMIN",
          organizationStatus: "PENDING",
        },
      ],
      platformRoles: [],
    });
  });

  test("AC-025: membership check reports active for a member and inactive for a non-member", async () => {
    const member = await get(
      `/internal/v1/organizations/${org}/memberships/${staff}`,
      "membership",
    );
    assert.deepEqual(member.json, {
      organizationId: org,
      userId: staff,
      active: true,
      role: "NGO_STAFF",
      organizationStatus: "PENDING",
    });
    const stranger = randomUUID();
    const none = await get(
      `/internal/v1/organizations/${org}/memberships/${stranger}`,
      "membership",
    );
    assert.equal(none.json["active"], false);
    assert.equal(none.json["role"], null);
  });

  test("AC-010: a removed member is gone from the very next snapshot and check", async () => {
    await h.uow.run(({ repositories }) =>
      repositories.memberships.remove(
        h.scopeFor(org, admin),
        staffMembershipId,
      ),
    );
    const snap = await get(
      `/internal/v1/users/${staff}/membership-snapshot`,
      "membership",
    );
    assert.deepEqual(snap.json["memberships"], []);
    const check = await get(
      `/internal/v1/organizations/${org}/memberships/${staff}`,
      "membership",
    );
    assert.equal(check.json["active"], false);
    assert.equal(check.json["role"], null);
  });

  test("AC-035: disabling an account and suspending an organization show on the very next call, and reversal too", async () => {
    const snapPath = `/internal/v1/users/${admin}/membership-snapshot`;
    await h.uow.run(({ repositories }) =>
      repositories.accountStatus.disableForInternal(admin, "test", admin),
    );
    assert.equal(
      (await get(snapPath, "membership")).json["accountStatus"],
      "DISABLED",
    );
    await h.uow.run(({ repositories }) =>
      repositories.accountStatus.enableForInternal(admin),
    );
    assert.equal(
      (await get(snapPath, "membership")).json["accountStatus"],
      "ACTIVE",
    );

    const setStatus = (
      status: "VERIFIED" | "SUSPENDED",
      before: "VERIFIED" | null,
    ) =>
      h.uow.run(async ({ repositories }) => {
        const o = await repositories.organizations.findByIdForInternal(org);
        await repositories.organizations.updateStatusForInternal(
          org,
          o?.aggregateVersion ?? 1,
          { status, statusBeforeSuspension: before },
        );
      });
    await setStatus("VERIFIED", null);
    await setStatus("SUSPENDED", "VERIFIED");
    const checkPath = `/internal/v1/organizations/${org}/memberships/${admin}`;
    assert.equal(
      (await get(checkPath, "membership")).json["organizationStatus"],
      "SUSPENDED",
    );
    const elig = `/internal/v1/organizations/${org}/eligibility-snapshot`;
    assert.equal((await get(elig, "snapshot")).json["status"], "SUSPENDED");
    const mine = (await get(snapPath, "membership")).json[
      "memberships"
    ] as Array<{
      organizationStatus: string;
    }>;
    assert.equal(mine[0]?.organizationStatus, "SUSPENDED");
  });

  test("AC-026, PRV-001: no snapshot carries names, contacts, addresses or other users' ids", async () => {
    const bodies = [
      (
        await get(
          `/internal/v1/users/${admin}/membership-snapshot`,
          "membership",
        )
      ).json,
      (
        await get(
          `/internal/v1/organizations/${org}/memberships/${admin}`,
          "membership",
        )
      ).json,
      (
        await get(
          `/internal/v1/organizations/${org}/eligibility-snapshot?userId=${admin}`,
          "snapshot",
        )
      ).json,
      (await get("/internal/v1/organizations/snapshots?limit=200", "snapshot"))
        .json,
    ];
    for (const body of bodies) {
      const text = JSON.stringify(body).toLowerCase();
      for (const secret of [
        h.tag,
        "legal",
        "phone",
        "email",
        "address",
        "contact",
        staff,
      ]) {
        assert.ok(!text.includes(secret.toLowerCase()), secret);
      }
    }
    const elig = bodies[2] as Record<string, unknown>;
    assert.deepEqual(Object.keys(elig).sort(), [
      "aggregateVersion",
      "callerMembership",
      "capabilities",
      "capabilityVersion",
      "organizationId",
      "organizationType",
      "serviceAreas",
      "status",
    ]);
  });

  test("FR-065: bulk paging is stable and complete when organizations are inserted mid-walk", async () => {
    const first = await h.admin.query(
      "SELECT created_at FROM organization.organization WHERE id = $1",
      [org],
    );
    const startedAt = (first.rows[0] as { created_at: Date }).created_at;
    const extra = [
      await h.newOrganization(randomUUID(), "DONOR"),
      await h.newOrganization(randomUUID(), "NGO"),
      await h.newOrganization(randomUUID(), "DONOR"),
    ];
    const initial = [org, ...extra];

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
      const items = r.json["items"] as Array<{ organizationId: string }>;
      assert.ok(items.length <= 2);
      seen.push(...items.map((i) => i.organizationId));
      cursor = r.json["nextCursor"] as string | null;
      pages += 1;
      if (pages === 1) late = await h.newOrganization(randomUUID(), "DONOR");
      assert.ok(pages < 50, "walk did not terminate");
    }
    assert.equal(new Set(seen).size, seen.length, "no duplicates");
    const mine = seen.filter((id) => [...initial, late].includes(id));
    assert.deepEqual(mine, [...initial, late], "no skips, creation order kept");

    const a = await get(
      "/internal/v1/organizations/snapshots?limit=2",
      "snapshot",
    );
    const b = await get(
      "/internal/v1/organizations/snapshots?limit=2",
      "snapshot",
    );
    assert.deepEqual(a.json, b.json);
  });

  test("validation: malformed ids, cursors and limits are 400, an unknown organization is 404", async () => {
    for (const [path, token] of [
      ["/internal/v1/users/not-a-uuid/membership-snapshot", "membership"],
      [`/internal/v1/organizations/x/memberships/${admin}`, "membership"],
      [`/internal/v1/organizations/${org}/memberships/x`, "membership"],
      ["/internal/v1/organizations/x/eligibility-snapshot", "snapshot"],
      ["/internal/v1/organizations/snapshots?limit=0", "snapshot"],
      ["/internal/v1/organizations/snapshots?cursor=garbage!", "snapshot"],
    ] as const) {
      assert.equal((await get(path, token)).status, 400, path);
    }
    const missing = await get(
      `/internal/v1/organizations/${randomUUID()}/eligibility-snapshot`,
      "snapshot",
    );
    assert.equal(missing.status, 404);
  });
});
