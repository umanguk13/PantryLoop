// PL-004 task 7.4 tests: GET /api/v1/donations/reference-data. No database.
// Validates: FR-105, AC-035.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import type { RequestHandler } from "express";
import type { DonationUnitOfWork } from "../src/modules/donation/infrastructure/prisma/repositories.ts";
import type { DonationPolicyConfig } from "../src/modules/donation/infrastructure/policy/policy-config.ts";
import {
  catalogVersion,
  getReferenceData,
} from "../src/modules/donation/application/get-reference-data.ts";
import { createDonationsRouter } from "../src/modules/donation/presentation/routers/donations.router.ts";

async function get(
  policy: DonationPolicyConfig,
  authChain: readonly RequestHandler[] = [],
): Promise<{ status: number; cache: string | null; body: unknown }> {
  const app = express();
  app.use(
    "/api/v1/donations",
    createDonationsRouter({
      uow: {} as unknown as DonationUnitOfWork,
      policy,
      authChain,
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const res = await fetch(
      `http://127.0.0.1:${String(port)}/api/v1/donations/reference-data`,
    );
    return {
      status: res.status,
      cache: res.headers.get("cache-control"),
      body: await res.json(),
    };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("no catalog configured: every catalog is configured:false with no values (AC-035)", async () => {
  const { status, cache, body } = await get({});
  assert.equal(status, 200);
  assert.equal(cache, "no-store");
  const notConfigured = { configured: false };
  assert.deepEqual(body, {
    catalogs: {
      categories: notConfigured,
      units: notConfigured,
      foodConditions: notConfigured,
      allergens: notConfigured,
      storageCodes: notConfigured,
      handlingCodes: notConfigured,
    },
  });
});

test("a configured catalog returns sorted values and a content version; others stay unconfigured", async () => {
  const { status, body } = await get({
    categoryCatalog: new Set(["B", "A"]),
  });
  assert.equal(status, 200);
  const catalogs = (body as { catalogs: Record<string, unknown> }).catalogs;
  assert.deepEqual(catalogs["categories"], {
    configured: true,
    version: catalogVersion(["A", "B"]),
    values: ["A", "B"],
  });
  assert.deepEqual(catalogs["units"], { configured: false });
});

test("the version depends on the content only", () => {
  assert.equal(catalogVersion(["A", "B"]), catalogVersion(["A", "B"]));
  assert.notEqual(catalogVersion(["A", "B"]), catalogVersion(["A", "C"]));
  const a = getReferenceData({ unitCatalog: new Set(["x", "y"]) });
  const b = getReferenceData({ unitCatalog: new Set(["y", "x"]) });
  assert.deepEqual(a, b);
});

test("the auth chain runs first and can reject before the handler", async () => {
  const deny: RequestHandler = (_req, res) => {
    res.status(401).json({ denied: true });
  };
  const { status, body } = await get({}, [deny]);
  assert.equal(status, 401);
  assert.deepEqual(body, { denied: true });
});
