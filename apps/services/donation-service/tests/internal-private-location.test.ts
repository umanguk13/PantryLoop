// PL-004 task 15.3: owner-side private-location read, factory level only. The route is NOT mounted (ADR-0002, OD-14).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  InMemoryServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import express from "express";
import type { DonationUnitOfWork } from "../src/modules/donation/infrastructure/prisma/repositories.ts";
import {
  createInternalAuth,
  INTERNAL_SCOPES,
} from "../src/modules/donation/presentation/middleware/internal-auth.middleware.ts";
import { createInternalPrivateLocationRouter } from "../src/modules/donation/presentation/routers/internal-private-location.router.ts";
import { createInternalRouter } from "../src/modules/donation/presentation/routers/internal.router.ts";
import { createHarness, type Harness } from "./integration/runtime.ts";

const ADDRESS = "Synthetic Private Address 77, Demo Lane";
const INSTRUCTIONS = "Synthetic private gate code";
const PURPOSE = "task:synthetic-123";

let h: Harness;
let org: string;
let servers: Server[] = [];
let url: string;
let failingUrl: string;
let combinedUrl: string;

async function listen(app: express.Express): Promise<string> {
  const s = app.listen(0, "127.0.0.1");
  servers.push(s);
  await new Promise<void>((resolve) => s.once("listening", resolve));
  return `http://127.0.0.1:${String((s.address() as AddressInfo).port)}`;
}

function buildAuth() {
  const verifier = new InMemoryServiceIdentityVerifier(() => 1_000);
  const base = {
    caller: "fulfillment-service",
    audience: "donation-service",
    expiresAt: 5_000,
  };
  verifier.issue("ok", {
    ...base,
    scopes: [INTERNAL_SCOPES.readLocationPrivate],
  });
  verifier.issue("wrong-scope", {
    ...base,
    scopes: [INTERNAL_SCOPES.readSnapshot],
  });
  return createInternalAuth({ verifier });
}

function appWith(mount: (app: express.Express) => void): express.Express {
  const app = express();
  app.use(correlationIdMiddleware());
  mount(app);
  app.use(
    errorHandler(
      createLogger({ service: "donation-service-test", level: "silent" }),
    ),
  );
  return app;
}

before(async () => {
  h = await createHarness();
  org = h.newOrganization();
  const internalAuth = buildAuth();
  url = await listen(
    appWith((app) =>
      app.use(
        "/internal/v1",
        createInternalPrivateLocationRouter({ uow: h.uow, internalAuth }),
      ),
    ),
  );
  const down = {
    run: () => Promise.reject(new Error("connection refused")),
  } as unknown as DonationUnitOfWork;
  failingUrl = await listen(
    appWith((app) =>
      app.use(
        "/internal/v1",
        createInternalPrivateLocationRouter({ uow: down, internalAuth }),
      ),
    ),
  );
  // The default internal router, with the dedicated token that would satisfy the scope.
  combinedUrl = await listen(
    appWith((app) =>
      app.use(
        "/internal/v1",
        createInternalRouter({
          uow: h.uow,
          policy: { listDefaultLimit: 2, listMaxLimit: 3 },
          internalAuth,
        }),
      ),
    ),
  );
});

after(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  servers = [];
  await h.cleanup();
});

async function seed(withLocation = true): Promise<string> {
  const id = randomUUID();
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, created_at, updated_at)
     VALUES ($1::uuid, $2::uuid, 'PUBLISHED', 'AVAILABLE', 3, 'Dal', 'COOKED', 10, 'kg', 12, 'kg',
        '2030-03-01T00:00:00Z', 'synthetic-creator', now(), now())`,
    [id, org],
  );
  if (withLocation) {
    await h.mig.query(
      `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng, pickup_instructions)
       VALUES ($1::uuid, $2, 23.0212345, 72.5712345, $3)`,
      [id, ADDRESS, INSTRUCTIONS],
    );
  }
  return id;
}

async function get(path: string, token = "ok", base = url) {
  const res = await fetch(`${base}/internal/v1${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const raw = await res.text();
  return {
    status: res.status,
    raw,
    body: raw.startsWith("{")
      ? (JSON.parse(raw) as Record<string, unknown>)
      : {},
    cache: res.headers.get("cache-control"),
  };
}

const codeOf = (body: Record<string, unknown>): unknown =>
  (body["error"] as { code?: unknown } | undefined)?.code;

async function auditRows(id: string) {
  return (
    await h.mig.query(
      `SELECT actor, action, outcome, metadata FROM donation.audit_event WHERE resource = 'donation:' || $1 ORDER BY occurred_at`,
      [id],
    )
  ).rows as {
    actor: string;
    action: string;
    outcome: string;
    metadata: Record<string, unknown>;
  }[];
}

test("returns the private location with no-store and audits without the address", async () => {
  const id = await seed();
  const r = await get(
    `/donations/${id}/private-location?purposeRef=${PURPOSE}`,
  );
  assert.equal(r.status, 200);
  assert.equal(r.cache, "no-store");
  assert.equal(r.body["exactAddress"], ADDRESS);
  assert.equal(r.body["pickupInstructions"], INSTRUCTIONS);
  const rows = await auditRows(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.action, "PRIVATE_LOCATION_READ_INTERNAL");
  assert.equal(rows[0]?.actor, "fulfillment-service");
  assert.equal(rows[0]?.outcome, "SUCCESS");
  assert.equal(rows[0]?.metadata["purposeRef"], PURPOSE);
  const dump = JSON.stringify(rows);
  for (const secret of [ADDRESS, INSTRUCTIONS, "23.0212345", "72.5712345"]) {
    assert.ok(!dump.includes(secret), `audit leaked ${secret}`);
  }
});

test("missing or empty purposeRef gives 400 and no disclosure", async () => {
  const id = await seed();
  for (const q of ["", "?purposeRef=", "?purposeRef=has space"]) {
    const r = await get(`/donations/${id}/private-location${q}`);
    assert.equal(r.status, 400, q);
    assert.ok(!r.raw.includes(ADDRESS));
  }
  assert.equal((await auditRows(id)).length, 0);
});

test("unknown donation, malformed id and donation without a location give 404", async () => {
  const noLocation = await seed(false);
  for (const id of [randomUUID(), noLocation]) {
    const r = await get(
      `/donations/${id}/private-location?purposeRef=${PURPOSE}`,
    );
    assert.equal(r.status, 404);
    assert.equal(codeOf(r.body), "NOT_FOUND");
  }
  const bad = await get(
    `/donations/not-a-uuid/private-location?purposeRef=${PURPOSE}`,
  );
  assert.equal(bad.status, 404);
  const denied = await auditRows(noLocation);
  assert.equal(denied[0]?.action, "ACCESS_DENIED");
  assert.equal(denied[0]?.outcome, "DENIED");
});

test("scope and credential are enforced", async () => {
  const id = await seed();
  const path = `/donations/${id}/private-location?purposeRef=${PURPOSE}`;
  assert.equal((await get(path, "wrong-scope")).status, 403);
  assert.equal((await get(path, "unknown-token")).status, 401);
  assert.equal((await auditRows(id)).length, 0);
});

test("dependency failure gives 503 UPSTREAM_UNAVAILABLE", async () => {
  const r = await get(
    `/donations/${randomUUID()}/private-location?purposeRef=${PURPOSE}`,
    "ok",
    failingUrl,
  );
  assert.equal(r.status, 503);
  assert.equal(codeOf(r.body), "UPSTREAM_UNAVAILABLE");
  assert.doesNotMatch(r.raw, /connection refused/);
});

test("createInternalRouter does not expose the private-location route (ADR-0002 OD-14)", async () => {
  const id = await seed();
  const r = await get(
    `/donations/${id}/private-location?purposeRef=${PURPOSE}`,
    "ok",
    combinedUrl,
  );
  assert.equal(r.status, 404);
  assert.ok(!r.raw.includes(ADDRESS));
  assert.equal((await auditRows(id)).length, 0);
});
