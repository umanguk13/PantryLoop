// PL-004 task 15.1: reservability snapshot and donation snapshot on /internal/v1. Real PostgreSQL via Compose.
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
import { evaluateReservable } from "../src/modules/donation/domain/hold.ts";
import type { DonationUnitOfWork } from "../src/modules/donation/infrastructure/prisma/repositories.ts";
import {
  createInternalAuth,
  INTERNAL_SCOPES,
} from "../src/modules/donation/presentation/middleware/internal-auth.middleware.ts";
import { createInternalRouter } from "../src/modules/donation/presentation/routers/internal.router.ts";
import { createHarness, type Harness } from "./integration/runtime.ts";

const NOW = new Date("2030-01-01T00:00:00Z");
const FUTURE = "2030-03-01T00:00:00Z";
const PAST = "2029-12-01T00:00:00Z";
const ADDRESS = "Synthetic Private Address 99, Demo Lane";
const INSTRUCTIONS = "Synthetic private gate code";
const CREATOR = "synthetic-creator-user";
const STORAGE_KEY = "synthetic/storage/key-abc.jpg";

const b64 = (o: object): string =>
  Buffer.from(JSON.stringify(o)).toString("base64url");
const userToken = `${b64({ alg: "HS256" })}.${b64({ sub: "u1", aud: "authenticated", role: "authenticated" })}.sig`;

let h: Harness;
let server: Server;
let failingServer: Server;
let baseUrl: string;
let failingUrl: string;
let org: string;

async function listen(app: express.Express): Promise<[Server, string]> {
  const s = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => s.once("listening", resolve));
  return [s, `http://127.0.0.1:${String((s.address() as AddressInfo).port)}`];
}

function buildApp(uow: DonationUnitOfWork): express.Express {
  const verifier = new InMemoryServiceIdentityVerifier(() => 1_000);
  const base = {
    caller: "reservation-service",
    audience: "donation-service",
    expiresAt: 5_000,
  };
  verifier.issue("reservability", {
    ...base,
    scopes: [INTERNAL_SCOPES.readReservability],
  });
  verifier.issue("snapshot", {
    ...base,
    scopes: [INTERNAL_SCOPES.readSnapshot],
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    "/internal/v1",
    createInternalRouter({
      uow,
      policy: { listDefaultLimit: 2, listMaxLimit: 3 },
      internalAuth: createInternalAuth({ verifier }),
      now: () => NOW,
    }),
  );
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
  [server, baseUrl] = await listen(buildApp(h.uow));
  // A unit of work whose database is down.
  const down = {
    run: () => Promise.reject(new Error("connection refused")),
  } as unknown as DonationUnitOfWork;
  [failingServer, failingUrl] = await listen(buildApp(down));
});

after(async () => {
  for (const s of [server, failingServer]) {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  await h.cleanup();
});

interface SeedOptions {
  listing?: string;
  availability?: string;
  deadline?: string | null;
  quantity?: number | null;
}

async function seed(options: SeedOptions = {}): Promise<string> {
  const id = randomUUID();
  const deadline = options.deadline === undefined ? FUTURE : options.deadline;
  const quantity = options.quantity === undefined ? 10 : options.quantity;
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, created_at, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, 3, 'Dal', 'COOKED', $5, 'kg', 12, 'kg', $6, $7, now(), now())`,
    [
      id,
      org,
      options.listing ?? "PUBLISHED",
      options.availability ?? "AVAILABLE",
      quantity,
      deadline,
      CREATOR,
    ],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_public (donation_id, approx_lat, approx_lng, public_label, locality_label)
     VALUES ($1::uuid, 23.02, 72.57, 'Demo Cafe', 'Navrangpura')`,
    [id],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng, pickup_instructions)
     VALUES ($1::uuid, $2, 23.0212345, 72.5712345, $3)`,
    [id, ADDRESS, INSTRUCTIONS],
  );
  return id;
}

async function call(
  path: string,
  token?: string,
  url = baseUrl,
): Promise<{
  status: number;
  body: Record<string, unknown>;
  raw: string;
  cache: string | null;
}> {
  const res = await fetch(`${url}/internal/v1${path}`, {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
  const raw = await res.text();
  return {
    status: res.status,
    body: raw.length === 0 ? {} : (JSON.parse(raw) as Record<string, unknown>),
    raw,
    cache: res.headers.get("cache-control"),
  };
}

function assertNoPrivateData(raw: string): void {
  for (const secret of [
    ADDRESS,
    INSTRUCTIONS,
    CREATOR,
    STORAGE_KEY,
    "23.0212345",
    "72.5712345",
    "exactAddress",
    "pickupInstructions",
    "storageKey",
    "createdByUserId",
  ]) {
    assert.ok(!raw.includes(secret), `response leaked ${secret}`);
  }
}

test("reservability matches evaluateReservable computed independently, for every state", async () => {
  const cases: {
    name: string;
    options: SeedOptions;
    hold?: boolean;
    listing: string;
    availability: string;
    deadline: string | null;
    quantity: number;
  }[] = [
    {
      name: "open",
      options: {},
      listing: "PUBLISHED",
      availability: "AVAILABLE",
      deadline: FUTURE,
      quantity: 10,
    },
    {
      name: "reserved",
      options: { availability: "RESERVED" },
      listing: "PUBLISHED",
      availability: "RESERVED",
      deadline: FUTURE,
      quantity: 10,
    },
    {
      name: "past deadline",
      options: { deadline: PAST },
      listing: "PUBLISHED",
      availability: "AVAILABLE",
      deadline: PAST,
      quantity: 10,
    },
    {
      name: "paused",
      options: { listing: "PAUSED" },
      listing: "PAUSED",
      availability: "AVAILABLE",
      deadline: FUTURE,
      quantity: 10,
    },
    {
      name: "held",
      options: {},
      hold: true,
      listing: "PUBLISHED",
      availability: "AVAILABLE",
      deadline: FUTURE,
      quantity: 10,
    },
    {
      name: "draft without deadline or quantity",
      options: { listing: "DRAFT", deadline: null, quantity: null },
      listing: "DRAFT",
      availability: "AVAILABLE",
      deadline: null,
      quantity: 0,
    },
  ];
  for (const c of cases) {
    const id = await seed(c.options);
    if (c.hold === true) {
      await h.mig.query(
        `INSERT INTO donation.donation_hold (donation_id, kind, placed_at) VALUES ($1::uuid, 'ADMIN_MODERATION', now())`,
        [id],
      );
    }
    const expected = evaluateReservable({
      listingStatus: c.listing as "PUBLISHED",
      availabilityStatus: c.availability as "AVAILABLE",
      activeHolds: c.hold === true ? ["ADMIN_MODERATION"] : [],
      collectionDeadline:
        c.deadline === null ? new Date(0) : new Date(c.deadline),
      now: NOW,
      currentQuantity: c.quantity,
    });
    const r = await call(`/donations/${id}/reservability`, "reservability");
    assert.equal(r.status, 200, c.name);
    assert.equal(r.cache, "no-store");
    assert.equal(r.body["reservable"], expected.reservable, c.name);
    assert.deepEqual(r.body["reasons"], expected.reasons, c.name);
    assert.equal(r.body["version"], 3);
    assert.equal(r.body["donorOrganizationId"], org);
    assert.deepEqual(
      r.body["holdKinds"],
      c.hold === true ? ["ADMIN_MODERATION"] : [],
    );
    assertNoPrivateData(r.raw);
  }
});

test("reservability reflects a hold released after the first read (no cache)", async () => {
  const id = await seed();
  await h.mig.query(
    `INSERT INTO donation.donation_hold (donation_id, kind, placed_at) VALUES ($1::uuid, 'FOOD_SAFETY_CONCERN', now())`,
    [id],
  );
  const held = await call(`/donations/${id}/reservability`, "reservability");
  assert.equal(held.body["reservable"], false);
  await h.mig.query(
    `UPDATE donation.donation_hold SET released_at = now() WHERE donation_id = $1::uuid`,
    [id],
  );
  const freed = await call(`/donations/${id}/reservability`, "reservability");
  assert.equal(freed.body["reservable"], true);
});

test("dependency failure gives 503 UPSTREAM_UNAVAILABLE and never reservable: true", async () => {
  const id = randomUUID();
  for (const [path, token] of [
    [`/donations/${id}/reservability`, "reservability"],
    [`/donations/${id}/snapshot`, "snapshot"],
  ] as const) {
    const r = await call(path, token, failingUrl);
    assert.equal(r.status, 503, path);
    assert.equal(
      (r.body["error"] as { code: string }).code,
      "UPSTREAM_UNAVAILABLE",
    );
    assert.doesNotMatch(r.raw, /reservable|connection refused/);
  }
});

test("donation snapshot carries declared fields and no private field", async () => {
  const id = await seed();
  await h.mig.query(
    `INSERT INTO donation.donation_image (donation_id, storage_key, content_type, size_bytes, position, uploaded_by_user_id)
     VALUES ($1::uuid, $2, 'image/jpeg', 100, 0, $3)`,
    [id, STORAGE_KEY, CREATOR],
  );
  const imageId = (
    await h.mig.query(
      `SELECT id::text AS id FROM donation.donation_image WHERE donation_id = $1::uuid`,
      [id],
    )
  ).rows[0]?.["id"] as string;
  const r = await call(`/donations/${id}/snapshot`, "snapshot");
  assert.equal(r.status, 200);
  assert.equal(r.cache, "no-store");
  assert.equal(r.body["id"], id);
  assert.equal(r.body["version"], 3);
  assert.equal(r.body["originalQuantity"], 12);
  assert.equal(r.body["currentQuantity"], 10);
  assert.deepEqual(r.body["imageIds"], [imageId]);
  assert.deepEqual(r.body["publicLocation"], {
    approxLat: 23.02,
    approxLng: 72.57,
    publicLabel: "Demo Cafe",
    localityLabel: "Navrangpura",
  });
  assertNoPrivateData(r.raw);
});

test("unknown and malformed donation ids give 404 NOT_FOUND", async () => {
  for (const [path, token] of [
    [`/donations/${randomUUID()}/reservability`, "reservability"],
    [`/donations/${randomUUID()}/snapshot`, "snapshot"],
    ["/donations/not-a-uuid/snapshot", "snapshot"],
  ] as const) {
    const r = await call(path, token);
    assert.equal(r.status, 404, path);
  }
});

test("a user token, a missing token and a mis-scoped token are rejected with no data", async () => {
  const id = await seed();
  const reservability = `/donations/${id}/reservability`;
  const snapshot = `/donations/${id}/snapshot`;

  for (const path of [reservability, snapshot]) {
    const user = await call(path, userToken);
    assert.equal(user.status, 403, path);
    assert.doesNotMatch(user.raw, /Dal|reservable/);
    const none = await call(path);
    assert.equal(none.status, 401, path);
  }
  // Each route requires its own scope.
  assert.equal((await call(reservability, "snapshot")).status, 403);
  assert.equal((await call(snapshot, "reservability")).status, 403);
});

test("bulk snapshots page without gaps or duplicates, even with inserts between pages", async () => {
  const bulkOrg = h.newOrganization();
  const insert = async (): Promise<string> => {
    const id = randomUUID();
    await h.mig.query(
      `INSERT INTO donation.donation (id, donor_organization_id, listing_status, availability_status, aggregate_version,
         food_name, created_by_user_id, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, 'DRAFT', 'AVAILABLE', 1, 'Bulk', $3, clock_timestamp(), clock_timestamp())`,
      [id, bulkOrg, CREATOR],
    );
    await new Promise((r) => setTimeout(r, 3));
    return id;
  };
  const initial: string[] = [];
  for (let i = 0; i < 5; i += 1) initial.push(await insert());
  const walk = async (
    between?: () => Promise<void>,
  ): Promise<{ ids: string[]; pages: number }> => {
    const ids: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r = await call(
        `/donations/snapshots?limit=2${cursor === null ? "" : `&cursor=${cursor}`}`,
        "snapshot",
      );
      assert.equal(r.status, 200);
      assert.equal(r.cache, "no-store");
      assertNoPrivateData(r.raw);
      const items = r.body["items"] as {
        id: string;
        donorOrganizationId: string;
      }[];
      assert.ok(items.length <= 2);
      for (const item of items) ids.push(item.id);
      cursor = r.body["nextCursor"] as string | null;
      pages += 1;
      if (pages === 1 && between !== undefined) await between();
    } while (cursor !== null);
    return { ids, pages };
  };
  const late: string[] = [];
  const result = await walk(async () => {
    late.push(await insert(), await insert());
    // An update must not move or duplicate a row.
    await h.mig.query(
      `UPDATE donation.donation SET aggregate_version = aggregate_version + 1, updated_at = now() WHERE id = $1::uuid`,
      [initial[0]],
    );
  });
  const mine = result.ids.filter((id) => [...initial, ...late].includes(id));
  assert.deepEqual(
    mine,
    [...initial, ...late],
    "ordered, complete, no duplicates",
  );
  assert.equal(
    new Set(result.ids).size,
    result.ids.length,
    "no duplicates overall",
  );
});

test("bulk snapshots default to the configured page size, cap the limit and reject bad input", async () => {
  await seed();
  await seed();
  await seed();
  const def = await call("/donations/snapshots", "snapshot");
  assert.equal((def.body["items"] as unknown[]).length, 2);
  assert.notEqual(def.body["nextCursor"], null);
  const capped = await call("/donations/snapshots?limit=1000", "snapshot");
  assert.equal((capped.body["items"] as unknown[]).length, 3);
  for (const q of [
    "limit=0",
    "limit=abc",
    "limit=",
    "cursor=!!!",
    `cursor=${Buffer.from('["x","y"]').toString("base64url")}`,
  ]) {
    const r = await call(`/donations/snapshots?${q}`, "snapshot");
    assert.equal(r.status, 400, q);
  }
});

test("bulk snapshots require the snapshot scope and fail with UPSTREAM_UNAVAILABLE when the database is down", async () => {
  assert.equal((await call("/donations/snapshots", userToken)).status, 403);
  assert.equal((await call("/donations/snapshots")).status, 401);
  assert.equal(
    (await call("/donations/snapshots", "reservability")).status,
    403,
  );
  const r = await call("/donations/snapshots", "snapshot", failingUrl);
  assert.equal(r.status, 503);
  assert.equal(
    (r.body["error"] as { code: string }).code,
    "UPSTREAM_UNAVAILABLE",
  );
});
