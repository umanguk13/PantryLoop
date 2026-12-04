/**
 * Task 7.2 unit tests: route gates and validation for profile update, organization read, listing
 * and public profile, with stub use cases (no database). AC-004 and AC-005 against the real
 * database are in tests/integration/profile-read-update.test.ts.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import type { ReadOrganization } from "../src/modules/organization/application/read-organization.ts";
import type { RegisterOrganization } from "../src/modules/organization/application/register-organization.ts";
import type {
  UpdateProfile,
  UpdateProfileInput,
} from "../src/modules/organization/application/update-profile.ts";
import type { OrganizationRole } from "../src/modules/organization/domain/role-compatibility.ts";
import type { OrganizationStatus } from "../src/modules/organization/domain/organization-status.ts";
import { createOrganizationsRouter } from "../src/modules/organization/presentation/routes/organizations.router.ts";
import { parseUpdateProfileBody } from "../src/modules/organization/presentation/schemas/organization.schema.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STAFF = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STRANGER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SUSPENDED_ADMIN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const MEMBERS = new Map<
  string,
  { role: OrganizationRole; organizationStatus: OrganizationStatus }
>([
  [ADMIN, { role: "DONOR_ADMIN", organizationStatus: "VERIFIED" }],
  [STAFF, { role: "DONOR_STAFF", organizationStatus: "VERIFIED" }],
  [SUSPENDED_ADMIN, { role: "DONOR_ADMIN", organizationStatus: "SUSPENDED" }],
]);

describe("profile read and update routes (no database)", () => {
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let updates: UpdateProfileInput[] = [];
  let publicReads: string[] = [];
  let denied: string[] = [];

  before(async () => {
    provider = await TestAuthProvider.create();
    const readOrganization: ReadOrganization = {
      readForMember: (scope) =>
        Promise.resolve({
          id: scope.organizationId,
          organizationType: "DONOR",
          displayName: "Corner Bakery",
          publicLabel: null,
          description: null,
          status: "VERIFIED",
          aggregateVersion: 1,
          callerRole: scope.callerRole,
        }),
      readPublic: (id) => {
        publicReads.push(id);
        return Promise.resolve({
          id,
          organizationType: "DONOR",
          displayName: "Corner Bakery",
          publicLabel: null,
          description: null,
        });
      },
      listForCaller: () => Promise.resolve([]),
    };
    const updateProfile: UpdateProfile = (input) => {
      updates.push(input);
      return Promise.resolve({
        id: input.scope.organizationId,
        organizationType: "DONOR",
        displayName: input.body.displayName ?? "Corner Bakery",
        publicLabel: null,
        description: null,
        status: "VERIFIED",
        aggregateVersion: input.body.expectedVersion + 1,
        callerRole: input.scope.callerRole,
        legalName: "Legal Ltd",
      });
    };
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createOrganizationsRouter({
        auth: {
          authProvider: provider,
          accounts: { findForInternal: () => Promise.resolve(null) },
        },
        registerOrganization: (() => {
          throw new Error("not used");
        }) as unknown as RegisterOrganization,
        readOrganization,
        updateProfile,
        tenant: {
          memberships: {
            findActiveMembership: (organizationId, userId) =>
              Promise.resolve(
                organizationId === ORG ? (MEMBERS.get(userId) ?? null) : null,
              ),
          },
          denialAudit: {
            recordDenied: (r) => {
              denied.push(r.reason);
              return Promise.resolve();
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

  after(() => {
    server.close();
  });

  async function call(
    method: string,
    path: string,
    user: string,
    body?: unknown,
  ): Promise<{
    status: number;
    json: Record<string, unknown>;
    cc: string | null;
  }> {
    const token = await provider.issueToken({ sub: user });
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      json: (await response.json()) as Record<string, unknown>,
      cc: response.headers.get("cache-control"),
    };
  }
  const code = (r: { json: Record<string, unknown> }): unknown =>
    (r.json["error"] as { code?: unknown } | undefined)?.code;
  const profilePath = `/api/v1/organizations/${ORG}/profile`;

  it("parseUpdateProfileBody requires expectedVersion, at least one change and no unknown fields", () => {
    assert.throws(() => parseUpdateProfileBody({ displayName: "X" }));
    assert.throws(() => parseUpdateProfileBody({ expectedVersion: 1 }));
    assert.throws(() =>
      parseUpdateProfileBody({
        expectedVersion: 1,
        displayName: "X",
        status: "VERIFIED",
      }),
    );
    assert.throws(() =>
      parseUpdateProfileBody({ expectedVersion: 0, displayName: "X" }),
    );
    assert.deepEqual(
      parseUpdateProfileBody({
        expectedVersion: 2,
        publicLabel: null,
        displayName: " A ",
      }),
      { expectedVersion: 2, displayName: "A", publicLabel: null },
    );
  });

  it("PATCH by an admin passes scope and trimmed body to the use case, no-store", async () => {
    updates = [];
    const r = await call("PATCH", profilePath, ADMIN, {
      expectedVersion: 1,
      displayName: "  New Name ",
    });
    assert.equal(r.status, 200);
    assert.equal(r.cc, "no-store");
    assert.equal(updates.length, 1);
    assert.equal(updates[0]?.scope.organizationId, ORG);
    assert.equal(updates[0]?.scope.callerUserId, ADMIN);
    assert.equal(updates[0]?.body.displayName, "New Name");
  });

  it("PATCH ignores a client-supplied organization id in the body (strict schema rejects it)", async () => {
    updates = [];
    const r = await call("PATCH", profilePath, ADMIN, {
      expectedVersion: 1,
      displayName: "X",
      organizationId: "99999999-9999-4999-8999-999999999999",
    });
    assert.equal(r.status, 400);
    assert.equal(code(r), "VALIDATION_FAILED");
    assert.equal(updates.length, 0);
  });

  it("PATCH without expectedVersion is VALIDATION_FAILED", async () => {
    updates = [];
    const r = await call("PATCH", profilePath, ADMIN, { displayName: "X" });
    assert.equal(r.status, 400);
    assert.equal(code(r), "VALIDATION_FAILED");
    assert.equal(updates.length, 0);
  });

  it("PATCH by staff is 403 FORBIDDEN and writes a denial", async () => {
    updates = [];
    denied = [];
    const r = await call("PATCH", profilePath, STAFF, {
      expectedVersion: 1,
      displayName: "X",
    });
    assert.equal(r.status, 403);
    assert.equal(code(r), "FORBIDDEN");
    assert.deepEqual(denied, ["ROLE_NOT_PERMITTED"]);
    assert.equal(updates.length, 0);
  });

  it("PATCH by a non-member is 404 NOT_FOUND and writes a denial", async () => {
    updates = [];
    denied = [];
    const r = await call("PATCH", profilePath, STRANGER, {
      expectedVersion: 1,
      displayName: "X",
    });
    assert.equal(r.status, 404);
    assert.equal(code(r), "NOT_FOUND");
    assert.deepEqual(denied, ["NOT_A_MEMBER"]);
    assert.equal(updates.length, 0);
  });

  it("PATCH on a SUSPENDED organization is 403 ORGANIZATION_SUSPENDED", async () => {
    updates = [];
    const r = await call("PATCH", profilePath, SUSPENDED_ADMIN, {
      expectedVersion: 1,
      displayName: "X",
    });
    assert.equal(r.status, 403);
    assert.equal(code(r), "ORGANIZATION_SUSPENDED");
    assert.equal(updates.length, 0);
  });

  it("GET {id} returns the member shape to a member and 404 to a non-member", async () => {
    const ok = await call("GET", `/api/v1/organizations/${ORG}`, STAFF);
    assert.equal(ok.status, 200);
    assert.equal(ok.cc, "no-store");
    assert.equal(ok.json["callerRole"], "DONOR_STAFF");
    const no = await call("GET", `/api/v1/organizations/${ORG}`, STRANGER);
    assert.equal(no.status, 404);
  });

  it("GET public-profile is open to any authenticated user and passes the id through", async () => {
    publicReads = [];
    const r = await call(
      "GET",
      `/api/v1/organizations/${ORG}/public-profile`,
      STRANGER,
    );
    assert.equal(r.status, 200);
    assert.deepEqual(publicReads, [ORG]);
    const anon = await fetch(
      `${base}/api/v1/organizations/${ORG}/public-profile`,
    );
    assert.equal(anon.status, 401);
  });

  it("GET list returns an items array", async () => {
    const r = await call("GET", "/api/v1/organizations", STRANGER);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { items: [] });
  });
});
