// PL-004 task 15.4: gaps in /internal/v1 coverage (AC-024, AC-025, AC-026; FR-090 to FR-094, SEC-005).
// Reservable parity, user-token and missing-scope rejection, no-private-field snapshots and bulk paging under
// inserts are covered in internal-snapshots.test.ts. Private-location behaviour is in internal-private-location.test.ts.
// This file adds wrong audience, expired token and the unmounted private-location route. Real PostgreSQL via Compose.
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
import {
  createInternalAuth,
  INTERNAL_SCOPES,
} from "../src/modules/donation/presentation/middleware/internal-auth.middleware.ts";
import { createInternalRouter } from "../src/modules/donation/presentation/routers/internal.router.ts";
import { createHarness, type Harness } from "./integration/runtime.ts";

const ADDRESS = "Synthetic Private Address 55, Demo Lane";

let h: Harness;
let server: Server;
let baseUrl: string;
let org: string;

before(async () => {
  h = await createHarness();
  org = h.newOrganization();
  const verifier = new InMemoryServiceIdentityVerifier(() => 1_000);
  const scopes = [
    INTERNAL_SCOPES.readReservability,
    INTERNAL_SCOPES.readSnapshot,
    INTERNAL_SCOPES.readLocationPrivate,
    INTERNAL_SCOPES.readPrivateLocation,
  ];
  verifier.issue("wrong-audience", {
    caller: "reservation-service",
    audience: "organization-service",
    scopes,
    expiresAt: 5_000,
  });
  verifier.issue("expired", {
    caller: "reservation-service",
    audience: "donation-service",
    scopes,
    expiresAt: 500,
  });
  verifier.issue("all-scopes", {
    caller: "fulfillment-service",
    audience: "donation-service",
    scopes,
    expiresAt: 5_000,
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    "/internal/v1",
    createInternalRouter({
      uow: h.uow,
      policy: { listDefaultLimit: 2, listMaxLimit: 3 },
      internalAuth: createInternalAuth({ verifier }),
    }),
  );
  app.use(
    errorHandler(
      createLogger({ service: "donation-service-test", level: "silent" }),
    ),
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await h.cleanup();
});

async function seed(): Promise<string> {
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
  await h.mig.query(
    `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng, pickup_instructions)
     VALUES ($1::uuid, $2, 23.0212345, 72.5712345, 'gate')`,
    [id, ADDRESS],
  );
  return id;
}

async function get(path: string, token: string) {
  const res = await fetch(`${baseUrl}/internal/v1${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: res.status, raw: await res.text() };
}

test("a token for another audience is rejected with 403 and no data on every internal route", async () => {
  const id = await seed();
  for (const path of [
    `/donations/${id}/reservability`,
    `/donations/${id}/snapshot`,
    "/donations/snapshots",
  ]) {
    const r = await get(path, "wrong-audience");
    assert.equal(r.status, 403, path);
    assert.doesNotMatch(r.raw, /Dal|reservable|items/);
  }
});

test("an expired service token is rejected with 401 on every internal route", async () => {
  const id = await seed();
  for (const path of [
    `/donations/${id}/reservability`,
    `/donations/${id}/snapshot`,
    "/donations/snapshots",
  ]) {
    assert.equal((await get(path, "expired")).status, 401, path);
  }
});

test("the private-location route is not mounted, even for a token with every private-location scope", async () => {
  const id = await seed();
  const r = await get(
    `/donations/${id}/private-location?purposeRef=task:synthetic-1`,
    "all-scopes",
  );
  assert.equal(r.status, 404);
  assert.ok(!r.raw.includes(ADDRESS));
  const audit = await h.mig.query(
    `SELECT 1 FROM donation.audit_event WHERE resource = 'donation:' || $1`,
    [id],
  );
  assert.equal(audit.rowCount, 0);
});
