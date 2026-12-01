// PL-004 task 15.5: property tests for the Internal_API, through the real internal router, the real UnitOfWork
// and the local Compose PostgreSQL. DB-backed, so numRuns stays modest.
//
// Property 28: The reservability snapshot never disagrees with the Reservable evaluation it is built from.
// Property 29: Bulk snapshot pagination is complete and duplicate-free.
// Property 33: The Internal_API requires a valid, correctly scoped service token.
//
// **Validates: Requirements FR-090, FR-092, SEC-005**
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
import fc from "fast-check";
import {
  evaluateReservable,
  HOLD_KINDS,
  type HoldKind,
} from "../../src/modules/donation/domain/hold.ts";
import type {
  AvailabilityStatus,
  ListingStatus,
} from "../../src/modules/donation/domain/listing-status.ts";
import {
  createInternalAuth,
  INTERNAL_SCOPES,
} from "../../src/modules/donation/presentation/middleware/internal-auth.middleware.ts";
import { createInternalRouter } from "../../src/modules/donation/presentation/routers/internal.router.ts";
import { createHarness, type Harness } from "../integration/runtime.ts";

const NOW = new Date("2030-01-01T00:00:00Z");
const NUM_RUNS = 25;
const MARKER = "P33MarkerFood";
const VERIFIER_NOW = 1_000;

const LISTING: readonly ListingStatus[] = [
  "DRAFT",
  "PUBLISHED",
  "PAUSED",
  "CANCELLED",
  "EXPIRED",
];
const AVAILABILITY: readonly AvailabilityStatus[] = [
  "AVAILABLE",
  "RESERVED",
  "COMPLETED",
];

const b64 = (o: object): string =>
  Buffer.from(JSON.stringify(o)).toString("base64url");
const userToken = `${b64({ alg: "HS256" })}.${b64({ sub: "u1", aud: "authenticated", role: "authenticated" })}.sig`;

let h: Harness;
let server: Server;
let baseUrl: string;
let verifier: InMemoryServiceIdentityVerifier;

before(async () => {
  h = await createHarness();
  verifier = new InMemoryServiceIdentityVerifier(() => VERIFIER_NOW);
  const all = [INTERNAL_SCOPES.readReservability, INTERNAL_SCOPES.readSnapshot];
  verifier.issue("full", {
    caller: "reservation-service",
    audience: "donation-service",
    scopes: all,
    expiresAt: 5_000,
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    "/internal/v1",
    createInternalRouter({
      uow: h.uow,
      policy: { listDefaultLimit: 2, listMaxLimit: 5 },
      internalAuth: createInternalAuth({ verifier }),
      now: () => NOW,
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

async function call(
  path: string,
  token?: string,
): Promise<{ status: number; body: Record<string, unknown>; raw: string }> {
  const res = await fetch(`${baseUrl}/internal/v1${path}`, {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
  const raw = await res.text();
  return {
    status: res.status,
    body: raw.length === 0 ? {} : (JSON.parse(raw) as Record<string, unknown>),
    raw,
  };
}

interface SeedInput {
  org: string;
  listing: ListingStatus;
  availability: AvailabilityStatus;
  deadline: Date | null;
  quantity: number | null;
  foodName: string;
  createdAt?: Date;
}

async function seed(input: SeedInput): Promise<string> {
  const id = randomUUID();
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, created_at, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, 3, $5, 'COOKED', $6, 'kg', $6, 'kg', $7, 'synthetic-creator',
        COALESCE($8::timestamptz, now()), now())`,
    [
      id,
      input.org,
      input.listing,
      input.availability,
      input.foodName,
      input.quantity,
      input.deadline,
      input.createdAt ?? null,
    ],
  );
  return id;
}

describe("PL-004 Internal_API properties", () => {
  test("Property 28: the reservability snapshot equals evaluateReservable over the same row", async () => {
    const org = h.newOrganization();
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...LISTING),
        fc.constantFrom(...AVAILABILITY),
        // Deadline offset from NOW in minutes (negative = past), or no deadline.
        fc.option(fc.integer({ min: -5_000, max: 5_000 }), { nil: null }),
        fc.constantFrom<number | null>(null, 0, 0.5, 7),
        fc.record({
          ORGANIZATION_SUSPENDED: fc.constantFrom("none", "active", "released"),
          FOOD_SAFETY_CONCERN: fc.constantFrom("none", "active", "released"),
          ADMIN_MODERATION: fc.constantFrom("none", "active", "released"),
        }),
        async (listing, availability, offset, quantity, holdStates) => {
          const deadline =
            offset === null ? null : new Date(NOW.getTime() + offset * 60_000);
          const id = await seed({
            org,
            listing,
            availability,
            deadline,
            quantity,
            foodName: "P28Food",
          });
          const active: HoldKind[] = [];
          for (const kind of HOLD_KINDS) {
            const state = holdStates[kind];
            if (state === "none") continue;
            await h.mig.query(
              `INSERT INTO donation.donation_hold (donation_id, kind, placed_at, released_at)
               VALUES ($1::uuid, $2::text::donation.hold_kind, now(), CASE WHEN $3::text = 'released' THEN now() END)`,
              [id, kind, state],
            );
            if (state === "active") active.push(kind);
          }
          const expected = evaluateReservable({
            listingStatus: listing,
            availabilityStatus: availability,
            activeHolds: active,
            collectionDeadline: deadline ?? new Date(0),
            now: NOW,
            currentQuantity: quantity ?? 0,
          });
          const r = await call(`/donations/${id}/reservability`, "full");
          assert.equal(r.status, 200);
          assert.equal(r.body["reservable"], expected.reservable);
          assert.deepEqual(r.body["reasons"], expected.reasons);
          assert.deepEqual(
            [...(r.body["holdKinds"] as string[])].sort(),
            [...active].sort(),
          );
          // Never reservable for any non-open state.
          if (
            listing !== "PUBLISHED" ||
            availability !== "AVAILABLE" ||
            active.length > 0 ||
            deadline === null ||
            deadline.getTime() <= NOW.getTime()
          ) {
            assert.equal(r.body["reservable"], false);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  test("Property 29: following nextCursor returns every donation once, in (createdAt, id) order", async () => {
    await fc.assert(
      fc.asyncProperty(
        // createdAt in whole seconds offsets so several rows collide on the same instant.
        fc.array(fc.integer({ min: 0, max: 3 }), {
          minLength: 0,
          maxLength: 9,
        }),
        fc.integer({ min: 1, max: 5 }),
        async (offsets, limit) => {
          const org = h.newOrganization();
          // Keep the table small: the walk visits every row, so drop earlier runs' bare draft rows.
          await h.mig.query(
            `DELETE FROM donation.donation WHERE food_name = 'P29Food'`,
          );
          const base = Date.UTC(2001, 0, 1);
          const mine: { id: string; at: number }[] = [];
          for (const o of offsets) {
            const at = base + o * 1000;
            const id = await seed({
              org,
              listing: "DRAFT",
              availability: "AVAILABLE",
              deadline: null,
              quantity: null,
              foodName: "P29Food",
              createdAt: new Date(at),
            });
            mine.push({ id, at });
          }
          const expected = [...mine]
            .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
            .map((m) => m.id);

          const all: string[] = [];
          let cursor: string | null = null;
          let guard = 0;
          do {
            const r: Awaited<ReturnType<typeof call>> = await call(
              `/donations/snapshots?limit=${String(limit)}${cursor === null ? "" : `&cursor=${cursor}`}`,
              "full",
            );
            assert.equal(r.status, 200);
            const items = r.body["items"] as { id: string }[];
            assert.ok(items.length <= limit);
            for (const item of items) all.push(item.id);
            cursor = r.body["nextCursor"] as string | null;
            guard += 1;
            assert.ok(guard < 1_000, "pagination did not terminate");
          } while (cursor !== null);

          assert.equal(new Set(all).size, all.length, "no duplicates");
          const set = new Set(expected);
          assert.deepEqual(
            all.filter((id) => set.has(id)),
            expected,
            "complete and in stable order",
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  test("Property 33: only a valid, correctly scoped service token reaches Internal_API data", async () => {
    const org = h.newOrganization();
    const id = await seed({
      org,
      listing: "PUBLISHED",
      availability: "AVAILABLE",
      deadline: new Date("2030-03-01T00:00:00Z"),
      quantity: 10,
      foodName: MARKER,
    });
    const routes = [
      {
        path: `/donations/${id}/reservability`,
        scope: INTERNAL_SCOPES.readReservability,
      },
      {
        path: `/donations/${id}/snapshot`,
        scope: INTERNAL_SCOPES.readSnapshot,
      },
      { path: "/donations/snapshots", scope: INTERNAL_SCOPES.readSnapshot },
    ];
    const allScopes = [
      INTERNAL_SCOPES.readReservability,
      INTERNAL_SCOPES.readSnapshot,
      INTERNAL_SCOPES.read,
    ];
    let n = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: routes.length - 1 }),
        fc.constantFrom("service", "user", "none", "malformed", "unknown"),
        fc.constantFrom("donation-service", "organization-service"),
        fc.subarray(allScopes),
        fc.boolean(),
        async (routeIndex, kind, audience, scopes, expired) => {
          const route = routes[routeIndex] as (typeof routes)[number];
          let token: string | undefined;
          if (kind === "service") {
            n += 1;
            token = verifier.issue(`p33-${String(n)}`, {
              caller: "reservation-service",
              audience,
              scopes,
              expiresAt: expired ? VERIFIER_NOW - 1 : 5_000,
            });
          } else if (kind === "user") token = userToken;
          else if (kind === "malformed") token = "not.a.token!";
          else if (kind === "unknown") token = "p33-unregistered";

          const r = await call(route.path, token);

          let expectedStatus: number;
          if (kind === "user") expectedStatus = 403;
          else if (kind !== "service") expectedStatus = 401;
          else if (expired) expectedStatus = 401;
          else if (audience !== "donation-service") expectedStatus = 403;
          else if (!scopes.includes(route.scope)) expectedStatus = 403;
          else expectedStatus = 200;

          assert.equal(r.status, expectedStatus);
          if (expectedStatus !== 200) {
            assert.ok(!r.raw.includes(MARKER), "rejected call leaked data");
            assert.doesNotMatch(r.raw, /"reservable"|"items"|exactAddress/);
          }
        },
      ),
      { numRuns: NUM_RUNS * 2 },
    );
  });
});
