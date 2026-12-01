import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  AppError,
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { createManageLocations } from "../src/modules/organization/application/manage-locations.ts";
import {
  createManageStorefrontDesignation,
  type ManageStorefrontDesignation,
} from "../src/modules/organization/application/manage-storefront-designation.ts";
import type { ManageLocations } from "../src/modules/organization/application/manage-locations.ts";
import { approximateCoordinates } from "../src/modules/organization/domain/location-approximation.ts";
import type { OrganizationRole } from "../src/modules/organization/domain/role-compatibility.ts";
import { createTenantScope } from "../src/modules/organization/domain/tenant-scope.ts";
import { createLocationsRouter } from "../src/modules/organization/presentation/routes/locations.router.ts";

// PL-003 task 7.4 unit tests: policy fail-closed in the use cases and route-level gating and
// response shapes with in-memory managers, so no database is needed. The policy values below are
// test-only configuration, not defaults of the service.

const ORG = "11111111-1111-4111-8111-111111111111";
const LOC = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STAFF = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const scope = createTenantScope({
  organizationId: ORG,
  callerUserId: ADMIN,
  callerRole: "DONOR_ADMIN",
});
const ctx = { scope, correlationId: "corr-unit" };

/** A unit of work that must never be reached. */
const explodingUow = {
  run: () => Promise.reject(new Error("uow must not run")),
  asCommonUnitOfWork: () => {
    throw new Error("unused");
  },
} as never;

describe("manage-locations policy (FR-022, AC-023)", () => {
  const input = { exactAddress: "1 Main St", exactLat: 52.5, exactLng: 13.4 };

  it("create and update fail with POLICY_NOT_CONFIGURED before any write when precision is unset", async () => {
    const manage = createManageLocations({
      uow: explodingUow,
      policy: () => ({}),
    });
    for (const call of [
      () => manage.create(ctx, input),
      () => manage.update(ctx, LOC, input),
    ]) {
      await assert.rejects(call, (e: unknown) => {
        assert.ok(e instanceof AppError);
        assert.equal(e.status, 503);
        assert.equal(e.code, "POLICY_NOT_CONFIGURED");
        return true;
      });
    }
  });

  it("an unusable configured precision also fails closed", async () => {
    const manage = createManageLocations({
      uow: explodingUow,
      policy: () => ({ publicCoordinatePrecisionMeters: 0 }),
    });
    await assert.rejects(
      () => manage.create(ctx, input),
      (e: unknown) =>
        e instanceof AppError && e.code === "POLICY_NOT_CONFIGURED",
    );
  });

  it("the domain approximation is deterministic and differs from the exact point", () => {
    const a = approximateCoordinates({ lat: 52.5201, lng: 13.4049 }, 500);
    const b = approximateCoordinates({ lat: 52.5201, lng: 13.4049 }, 500);
    assert.deepEqual(a, b);
    assert.notEqual(a.lat, 52.5201);
  });
});

describe("storefront designation policy (FR-025)", () => {
  it("rejects with POLICY_NOT_CONFIGURED when the consent policy version is unset", async () => {
    const manage = createManageStorefrontDesignation({
      uow: {
        run: (work: (c: never) => Promise<unknown>) =>
          work({
            repositories: {
              locations: {
                getPrivate: () =>
                  Promise.resolve({ exactAddress: "1 Main St" }),
              },
            },
            audit: { record: () => Promise.resolve() },
          } as never),
        asCommonUnitOfWork: () => {
          throw new Error("unused");
        },
      } as never,
      policy: () => ({}),
    });
    await assert.rejects(
      () => manage.designate(ctx, LOC, { consentConfirmed: true }),
      (e: unknown) =>
        e instanceof AppError &&
        e.status === 503 &&
        e.code === "POLICY_NOT_CONFIGURED",
    );
  });

  it("rejects with CONSENT_REQUIRED when consent is not confirmed", async () => {
    let wrote = false;
    const manage = createManageStorefrontDesignation({
      uow: {
        run: (work: (c: never) => Promise<unknown>) =>
          work({
            repositories: {
              locations: {
                getPrivate: () =>
                  Promise.resolve({ exactAddress: "1 Main St" }),
                activateStorefront: () => {
                  wrote = true;
                  return Promise.resolve(true);
                },
              },
              consents: {
                record: () => {
                  wrote = true;
                  return Promise.resolve({ id: "x" });
                },
              },
            },
            audit: { record: () => Promise.resolve() },
          } as never),
        asCommonUnitOfWork: () => {
          throw new Error("unused");
        },
      } as never,
      policy: () => ({
        consentPolicyVersions: {
          STOREFRONT_ADDRESS_PUBLIC_DESIGNATION: "test-v1",
        },
      }),
    });
    await assert.rejects(
      () => manage.designate(ctx, LOC, { consentConfirmed: false }),
      (e: unknown) =>
        e instanceof AppError &&
        e.status === 422 &&
        e.code === "CONSENT_REQUIRED",
    );
    assert.equal(wrote, false);
  });
});

describe("locations router", () => {
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let writes = 0;
  let suspended = false;

  const manageLocations = {
    listPublic: () =>
      Promise.resolve([
        {
          locationId: LOC,
          organizationId: ORG,
          approxLat: 52.5,
          approxLng: 13.4,
          publicLabel: "Main",
          storefrontAddress: null,
        },
      ]),
    getPrivate: () =>
      Promise.resolve({
        kind: "ok" as const,
        location: {
          locationId: LOC,
          organizationId: ORG,
          exactAddress: "1 Main St",
          exactLat: 52.5201,
          exactLng: 13.4049,
        },
      }),
    create: () => {
      writes += 1;
      return Promise.resolve({ locationId: LOC });
    },
    update: () => {
      writes += 1;
      return Promise.resolve({ kind: "ok" as const, locationId: LOC });
    },
  } as unknown as ManageLocations;
  const manageStorefront = {
    designate: () => {
      writes += 1;
      return Promise.resolve({ locationId: LOC, designated: true });
    },
    revoke: () => {
      writes += 1;
      return Promise.resolve({ locationId: LOC, designated: false });
    },
  } as unknown as ManageStorefrontDesignation;

  before(async () => {
    provider = await TestAuthProvider.create();
    const roles = new Map<string, OrganizationRole>([
      [ADMIN, "DONOR_ADMIN"],
      [STAFF, "DONOR_STAFF"],
    ]);
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createLocationsRouter({
        auth: {
          authProvider: provider,
          accounts: { findForInternal: () => Promise.resolve(null) },
        },
        memberships: {
          findActiveMembership: (_org, userId) => {
            const role = roles.get(userId);
            return Promise.resolve(
              role === undefined
                ? null
                : {
                    role,
                    organizationStatus: suspended ? "SUSPENDED" : "VERIFIED",
                  },
            );
          },
        },
        denialAudit: { recordDenied: () => Promise.resolve() },
        manageLocations,
        manageStorefront,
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
    user: string,
    method: string,
    path: string,
    body?: unknown,
  ) {
    const token = await provider.issueToken({ sub: user });
    const r = await fetch(
      `${base}/api/v1/organizations/${ORG}/locations${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    return {
      status: r.status,
      cache: r.headers.get("cache-control"),
      json: (await r.json()) as Record<string, unknown>,
    };
  }

  const valid = { exactAddress: "1 Main St", exactLat: 52.5, exactLng: 13.4 };

  it("a staff member reads only the public shape (no exact field, no no-store requirement)", async () => {
    const r = await call(STAFF, "GET", "");
    assert.equal(r.status, 200);
    const text = JSON.stringify(r.json);
    assert.ok(!text.includes("exact"));
    assert.ok(!text.includes("1 Main St"));
  });

  it("the private read is admin only, no-store, and carries no public field", async () => {
    const staff = await call(STAFF, "GET", `/${LOC}/private`);
    assert.equal(staff.status, 403);
    const admin = await call(ADMIN, "GET", `/${LOC}/private`);
    assert.equal(admin.status, 200);
    assert.equal(admin.cache, "no-store");
    assert.deepEqual(Object.keys(admin.json).sort(), [
      "exactAddress",
      "exactLat",
      "exactLng",
      "locationId",
    ]);
  });

  it("rejects staff on every write route before the use case runs", async () => {
    const before = writes;
    for (const [method, path, body] of [
      ["POST", "", valid],
      ["PUT", `/${LOC}`, valid],
      ["PUT", `/${LOC}/storefront-designation`, { consent: true }],
      ["DELETE", `/${LOC}/storefront-designation`, undefined],
    ] as const) {
      const r = await call(STAFF, method, path, body);
      assert.equal(r.status, 403, `${method} ${path}`);
    }
    assert.equal(writes, before);
  });

  it("validates bodies without echoing values", async () => {
    const before = writes;
    const range = await call(ADMIN, "POST", "", { ...valid, exactLat: 123 });
    assert.equal(range.status, 400);
    const extra = await call(ADMIN, "POST", "", { ...valid, approxLat: 1 });
    assert.equal(extra.status, 400);
    const bad = await call(ADMIN, "PUT", `/${LOC}/storefront-designation`, {
      consent: "secret-yes",
    });
    assert.equal(bad.status, 400);
    assert.ok(!JSON.stringify(bad.json).includes("secret-yes"));
    assert.equal(writes, before);
  });

  it("creates with Admin_Role and returns identifiers only", async () => {
    const r = await call(ADMIN, "POST", "", valid);
    assert.equal(r.status, 201);
    assert.deepEqual(r.json, { locationId: LOC });
  });

  it("blocks writes while SUSPENDED but still allows reads", async () => {
    suspended = true;
    try {
      assert.equal((await call(ADMIN, "POST", "", valid)).status, 403);
      assert.equal((await call(ADMIN, "GET", "")).status, 200);
    } finally {
      suspended = false;
    }
  });
});
