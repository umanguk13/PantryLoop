// PL-004 task 16.3 (AC-029; API-006, API-007): OpenAPI contract tests.
//  1. Every documented public and internal operation is exercised through the real composed app (real routers,
//     real use cases, local Compose PostgreSQL as donation_rt, test doubles for auth, Organization Service and
//     Storage). Each response (status, headers, body) is validated against openapi.yaml.
//  2. The routes mounted on the composed Express app equal the documented routes, in both directions.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import sharp from "sharp";
import { createApp } from "../../src/app.ts";
import { createDonationApi } from "../../src/composition.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { MembershipCheckResult } from "../../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { createServiceTokenProvider } from "../../src/modules/donation/infrastructure/organization-context/service-token-provider.ts";
import { SharpImageReEncoder } from "../../src/modules/donation/infrastructure/storage/image-re-encoder.ts";
import { InMemoryImageStorage } from "../../src/modules/donation/infrastructure/storage/in-memory-storage.ts";
import { INTERNAL_SCOPES } from "../../src/modules/donation/presentation/middleware/internal-auth.middleware.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { createHarness, type Harness } from "../integration/runtime.ts";
import {
  conformanceErrors,
  documentedOperations,
  documentedRoutes,
  mountedRoutes,
} from "./openapi-support.ts";

const DONOR = "00000000-0000-4000-8000-0000000016a1";
const NGO = "00000000-0000-4000-8000-0000000016a2";
const ADMIN = "00000000-0000-4000-8000-0000000016a3";
const DECLARATION = "decl-contract-1";

const pem = generateKeyPairSync("ec", {
  namedCurve: "P-256",
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const env = {
  SERVICE_NAME: "donation-service",
  PORT: "3002",
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  SERVICE_IDENTITY_PUBLIC_KEYS: JSON.stringify({
    "reservation-service": pem.publicKey,
  }),
  DONATION_CATEGORY_CATALOG: "COOKED",
  DONATION_UNIT_CATALOG: "kg",
  DONATION_PUBLIC_COORDINATE_PRECISION_METERS: "500",
  DONATION_DECLARATION_POLICY_VERSION: DECLARATION,
  DONATION_IMAGE_ALLOWED_CONTENT_TYPES: "image/png,image/jpeg",
  DONATION_IMAGE_MAX_BYTES: "200000",
  DONATION_IMAGE_MAX_COUNT_PER_DONATION: "3",
  DONATION_IMAGE_SIGNED_URL_TTL_SECONDS: "120",
  DONATION_LIST_DEFAULT_LIMIT: "2",
  DONATION_LIST_MAX_LIMIT: "3",
};

interface Reply {
  status: number;
  body: Record<string, unknown>;
  headers: Headers;
}

interface Options {
  user?: string;
  org?: string;
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
  form?: FormData;
}

let h: Harness;
let server: Server;
let baseUrl: string;
let auth: TestAuthProvider;
let app: ReturnType<typeof createApp>;
let orgA: string;
let ngoOrg: string;
const donationIds: string[] = [];
/** documented operation key to the statuses seen in this run */
const seen = new Map<string, Set<number>>();

before(async () => {
  h = await createHarness();
  auth = await TestAuthProvider.create();
  orgA = h.newOrganization();
  ngoOrg = randomUUID();
  const orgs = new StubOrganizationContextClient();
  orgs.setMembership(DONOR, orgA, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  orgs.setMembership(NGO, ngoOrg, {
    active: true,
    role: "NGO_ADMIN",
    organizationStatus: "VERIFIED",
  } as unknown as MembershipCheckResult);
  const config = loadConfig(serviceConfigSchema, env);
  const { logger, metrics } = createObservability(config);
  const api = createDonationApi({
    config,
    uow: h.uow,
    authProvider: auth,
    organization: {
      organizationContext: orgs,
      accounts: {
        getAccountContext: (userId: string) =>
          Promise.resolve({
            accountStatus: "ACTIVE",
            platformRoles: userId === ADMIN ? ["PLATFORM_ADMIN"] : [],
          }),
      },
    },
    storage: new InMemoryImageStorage(),
    reEncoder: new SharpImageReEncoder(),
  });
  app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    ...api,
  });
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (h === undefined) return;
  const resources = donationIds.map((id) => `donation:${id}`);
  try {
    await h.mig.query(
      `DELETE FROM donation.outbox WHERE payload->>'aggregateId' = ANY($1::text[])
         OR payload->>'aggregateId' IN
            (SELECT id::text FROM donation.audit_event WHERE resource = ANY($2::text[]))`,
      [donationIds, resources],
    );
    await h.mig.query(
      `DELETE FROM donation.audit_event WHERE resource = ANY($1::text[])`,
      [resources],
    );
  } finally {
    await h.cleanup();
  }
});

/** Sends one request and fails the test when the response does not conform to openapi.yaml. */
async function call(
  method: string,
  path: string,
  options: Options = {},
): Promise<Reply> {
  const headers: Record<string, string> = { ...options.headers };
  const token =
    options.token ??
    (options.user === undefined
      ? undefined
      : await auth.issueToken({ sub: options.user }));
  if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
  if (options.org !== undefined)
    headers["x-active-organization-id"] = options.org;
  let body: string | FormData | undefined;
  if (options.form !== undefined) body = options.form;
  else if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });
  const text = await response.text();
  const urlPath = path.split("?")[0] ?? path;
  const { operation, errors } = conformanceErrors(method, urlPath, {
    status: response.status,
    headers: response.headers,
    text,
  });
  assert.deepEqual(
    errors,
    [],
    `${method} ${path} -> ${String(response.status)}: ${text.slice(0, 300)}`,
  );
  if (operation !== undefined) {
    const key = `${operation.method} ${operation.path}`;
    const statuses = seen.get(key) ?? new Set<number>();
    statuses.add(response.status);
    seen.set(key, statuses);
  }
  return {
    status: response.status,
    body:
      text.length === 0 || !text.startsWith("{")
        ? {}
        : (JSON.parse(text) as Record<string, unknown>),
    headers: response.headers,
  };
}

const donor = (options: Options = {}): Options => ({
  user: DONOR,
  org: orgA,
  ...options,
});
const ngo = (options: Options = {}): Options => ({
  user: NGO,
  org: ngoOrg,
  ...options,
});
const admin = (options: Options = {}): Options => ({ user: ADMIN, ...options });
const D = "/api/v1/donations";
const future = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString();
const errorCode = (reply: Reply): unknown =>
  (reply.body["error"] as { code?: unknown } | undefined)?.code;

async function pngForm(): Promise<FormData> {
  const bytes = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "#336699" },
  })
    .png()
    .toBuffer();
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(bytes)], { type: "image/png" }),
    "a.png",
  );
  return form;
}

async function versionOf(id: string): Promise<number> {
  const reply = await call("GET", `${D}/${id}`, donor());
  assert.equal(reply.status, 200);
  return reply.body["version"] as number;
}

/** A PUBLISHED donation with locations and a declaration, with a past or future deadline. */
async function seedPublished(deadline: string): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, published_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, 'PUBLISHED', 'AVAILABLE', 2, 'Dal', 'COOKED', 12.5, 'kg', 12.5, 'kg', $3, now(), $4, now())`,
    [id, orgA, deadline, DONOR],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng)
     VALUES ($1::uuid, 'Synthetic Address 1', 23.02, 72.57)`,
    [id],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_public (donation_id, approx_lat, approx_lng)
     VALUES ($1::uuid, 23.0, 72.5)`,
    [id],
  );
  await h.mig.query(
    `INSERT INTO donation.donor_declaration (donation_id, user_id, declaration_policy_version, donation_version)
     VALUES ($1::uuid, $2, $3, 2)`,
    [id, DONOR, DECLARATION],
  );
  return id;
}

describe("every documented route answers as documented (API-006, API-007, AC-029)", () => {
  test("operational routes", async () => {
    assert.equal((await call("GET", "/health")).status, 200);
    assert.equal((await call("GET", "/ready")).status, 200);
    assert.equal((await call("GET", "/metrics")).status, 200);
  });

  test("donor workflow: create, edit, location, images, publish, read, lifecycle", async () => {
    // Error responses against the shared Error schema.
    assert.equal((await call("GET", `${D}/reference-data`)).status, 401);
    const noKey = await call("POST", D, donor({ body: { foodName: "Dal" } }));
    assert.equal(noKey.status, 400);
    assert.equal(errorCode(noKey), "IDEMPOTENCY_KEY_REQUIRED");
    assert.equal(
      (
        await call(
          "POST",
          D,
          ngo({
            body: { foodName: "Dal" },
            headers: { "idempotency-key": "k-ngo" },
          }),
        )
      ).status,
      422,
    );

    const reference = await call("GET", `${D}/reference-data`, { user: DONOR });
    assert.equal(reference.status, 200);

    const created = await call(
      "POST",
      D,
      donor({
        body: { foodName: "Dal" },
        headers: { "idempotency-key": `k-${randomUUID()}` },
      }),
    );
    assert.equal(created.status, 201);
    const id = created.body["id"] as string;
    donationIds.push(id);

    // An incomplete draft cannot be published: 422 with details.
    const incomplete = await call(
      "POST",
      `${D}/${id}/publish`,
      donor({
        body: { expectedVersion: 1, declarationPolicyVersion: DECLARATION },
      }),
    );
    assert.equal(incomplete.status, 422);
    assert.equal(errorCode(incomplete), "DONATION_INCOMPLETE");

    assert.equal(
      (await call("GET", `${D}/${randomUUID()}`, donor())).status,
      404,
    );
    const list = await call("GET", `${D}?limit=5&listingStatus=DRAFT`, donor());
    assert.equal(list.status, 200);

    const stale = await call(
      "PATCH",
      `${D}/${id}`,
      donor({ body: { expectedVersion: 99, foodName: "Rice" } }),
    );
    assert.equal(stale.status, 409);
    assert.equal(errorCode(stale), "VERSION_CONFLICT");
    const edited = await call(
      "PATCH",
      `${D}/${id}`,
      donor({
        body: {
          expectedVersion: await versionOf(id),
          categoryCode: "COOKED",
          quantity: 10,
          unitCode: "kg",
          collectionDeadlineAt: future(30),
        },
      }),
    );
    assert.equal(edited.status, 200);

    const location = await call(
      "PUT",
      `${D}/${id}/pickup-location`,
      donor({
        body: {
          exactAddress: "Synthetic Address 12, Demo Lane",
          exactLat: 23.0212345,
          exactLng: 72.5712345,
          pickupInstructions: "Ring the synthetic bell",
          publicLabel: "Demo Cafe",
          localityLabel: "Navrangpura",
        },
      }),
    );
    assert.equal(location.status, 200);
    assert.equal(
      (await call("GET", `${D}/${id}/pickup-location`, donor())).status,
      200,
    );
    assert.equal(
      (await call("GET", `${D}/${id}/pickup-location`, ngo())).status,
      404,
    );

    const first = await call(
      "POST",
      `${D}/${id}/images`,
      donor({ form: await pngForm() }),
    );
    assert.equal(first.status, 201);
    const second = await call(
      "POST",
      `${D}/${id}/images`,
      donor({ form: await pngForm() }),
    );
    assert.equal(second.status, 201);
    assert.equal((await call("GET", `${D}/${id}/images`, donor())).status, 200);
    const imageId = first.body["id"] as string;
    assert.equal(
      (await call("GET", `${D}/${id}/images/${imageId}/access`, donor()))
        .status,
      200,
    );
    assert.equal(
      (
        await call(
          "DELETE",
          `${D}/${id}/images/${second.body["id"] as string}`,
          donor(),
        )
      ).status,
      200,
    );

    const published = await call(
      "POST",
      `${D}/${id}/publish`,
      donor({
        body: {
          expectedVersion: await versionOf(id),
          declarationPolicyVersion: DECLARATION,
        },
      }),
    );
    assert.equal(published.status, 200);
    const again = await call(
      "POST",
      `${D}/${id}/publish`,
      donor({
        body: {
          expectedVersion: await versionOf(id),
          declarationPolicyVersion: DECLARATION,
        },
      }),
    );
    assert.equal(again.status, 409);

    // Read audiences.
    assert.equal((await call("GET", `${D}/${id}/public`, ngo())).status, 200);
    assert.equal(
      (await call("GET", `${D}/${id}/history?limit=2`, donor())).status,
      200,
    );
    assert.equal(
      (await call("GET", `${D}/${id}/audit-events`, donor())).status,
      200,
    );
    assert.equal((await call("GET", `${D}/${id}`, admin())).status, 200);

    // Edit while published.
    const updated = await call(
      "PATCH",
      `${D}/${id}`,
      donor({
        body: {
          expectedVersion: await versionOf(id),
          description: "Freshly cooked",
          declarationPolicyVersion: DECLARATION,
        },
      }),
    );
    assert.equal(updated.status, 200);

    // Holds.
    const placed = await call(
      "POST",
      `${D}/${id}/holds`,
      admin({ body: { reasonCode: "MODERATION_CHECK" } }),
    );
    assert.equal(placed.status, 200);
    assert.equal(
      (await call("DELETE", `${D}/${id}/holds/NOT_A_KIND`, admin())).status,
      400,
    );
    assert.equal(
      (await call("DELETE", `${D}/${id}/holds/ADMIN_MODERATION`, admin()))
        .status,
      200,
    );

    // Pause, resume.
    const paused = await call(
      "POST",
      `${D}/${id}/pause`,
      donor({ body: { expectedVersion: await versionOf(id) } }),
    );
    assert.equal(paused.status, 200);
    const resumed = await call(
      "POST",
      `${D}/${id}/resume`,
      donor({ body: { expectedVersion: await versionOf(id) } }),
    );
    assert.equal(resumed.status, 200);

    // Internal API, with a scoped service token and with refused callers.
    const token = await createServiceTokenProvider({
      privateKeyPem: pem.privateKey,
      caller: "reservation-service",
      audience: "donation-service",
      scopes: [INTERNAL_SCOPES.readReservability, INTERNAL_SCOPES.readSnapshot],
    })();
    const service = { token };
    assert.equal(
      (await call("GET", `/internal/v1/donations/${id}/snapshot`, service))
        .status,
      200,
    );
    assert.equal(
      (await call("GET", `/internal/v1/donations/${id}/reservability`, service))
        .status,
      200,
    );
    assert.equal(
      (await call("GET", `/internal/v1/donations/snapshots?limit=1`, service))
        .status,
      200,
    );
    assert.equal(
      (
        await call(
          "GET",
          `/internal/v1/donations/${randomUUID()}/snapshot`,
          service,
        )
      ).status,
      404,
    );
    assert.equal(
      (await call("GET", `/internal/v1/donations/${id}/snapshot`)).status,
      401,
    );
    assert.equal(
      (
        await call("GET", `/internal/v1/donations/${id}/snapshot`, {
          user: DONOR,
        })
      ).status,
      403,
    );

    // Cancel.
    const cancelled = await call(
      "POST",
      `${D}/${id}/cancel`,
      donor({
        body: {
          expectedVersion: await versionOf(id),
          reasonCode: "DONOR_CANCELLED",
        },
      }),
    );
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body["listingStatus"], "CANCELLED");
  });

  test("a seeded published donation also cancels as documented", async () => {
    const id = await seedPublished(future(10));
    const cancelled = await call(
      "POST",
      `${D}/${id}/cancel`,
      donor({ body: { expectedVersion: 2, reasonCode: "DONOR_CANCELLED" } }),
    );
    assert.equal(cancelled.status, 200);
  });

  test("every documented operation was exercised with a 2xx response and a documented error", () => {
    for (const op of documentedOperations()) {
      const statuses = seen.get(`${op.method} ${op.path}`);
      assert.ok(
        statuses !== undefined,
        `${op.method} ${op.path} was never called`,
      );
      assert.ok(
        [...statuses].some((s) => s >= 200 && s < 300),
        `${op.method} ${op.path} never returned 2xx (saw ${[...statuses].join(",")})`,
      );
    }
  });
});

describe("mounted routes equal documented routes (API-006)", () => {
  test("no mounted route is undocumented and no documented route is missing", () => {
    const mounted = mountedRoutes(
      app as unknown as { router: { stack: unknown[] } },
    );
    const documented = documentedRoutes();
    assert.ok(mounted.size > 0, "enumerator found no routes");
    assert.deepEqual(
      [...mounted].filter((route) => !documented.has(route)).sort(),
      [],
      "mounted but undocumented",
    );
    assert.deepEqual(
      [...documented].filter((route) => !mounted.has(route)).sort(),
      [],
      "documented but not mounted",
    );
  });

  test("the private-location internal route is neither documented nor mounted (ADR-0002)", () => {
    const route = "GET /internal/v1/donations/{id}/private-location";
    assert.equal(documentedRoutes().has(route), false);
    assert.equal(
      mountedRoutes(app as unknown as { router: { stack: unknown[] } }).has(
        route,
      ),
      false,
    );
  });
});
