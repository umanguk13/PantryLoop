// PL-004 task 12.4: property tests for the reservation/fulfillment/incident consumers and the hold release
// authority, against the real local Compose PostgreSQL as donation_rt (consumers and routes use the real
// UnitOfWork). DB-backed, so numRuns stays modest and every run uses fresh donations.
//
// Property 24: Reservation release returns a Donation to its exact prior content.
// Property 25: Completion is terminal.
// Property 26: Hold release authority is exactly as declared.
// Property 27: Event consumption is idempotent and monotonic.
//
// **Validates: Requirements FR-081, FR-082, FR-087, FR-089**
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import express from "express";
import fc from "fast-check";
import { CONSUMER_HANDLERS } from "../../src/messaging/consumers.ts";
import { evaluateReservable } from "../../src/modules/donation/domain/hold.ts";
import type { HoldKind } from "../../src/modules/donation/domain/hold.ts";
import type { MembershipCheckResult } from "../../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../../src/modules/donation/infrastructure/policy/policy-config.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import { CONSUMED_EVENT_FIXTURES } from "../fixtures/consumed-events.ts";
import { createHarness, type Harness } from "../integration/runtime.ts";

const ADMIN = "00000000-0000-4000-8000-0000000000e1";
const DONOR = "00000000-0000-4000-8000-0000000000e2";
const NOW = new Date("2030-01-01T00:00:00.000Z");
const FUTURE = "2030-03-01T00:00:00Z";
const DECLARATION = "decl-cons-prop-1";

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
const donationIds: string[] = [];
const eventIds: string[] = [];

const policy = {
  declarationPolicyVersion: DECLARATION,
  categoryCatalog: new Set(["COOKED", "BAKERY"]),
} as unknown as DonationPolicyConfig;

before(async () => {
  h = await createHarness();
  auth = await TestAuthProvider.create();
  const token = userTokenMiddleware(auth);
  const account = accountStatusMiddleware({
    getAccountContext: (userId: string) =>
      Promise.resolve({
        accountStatus: "ACTIVE",
        platformRoles: userId === ADMIN ? ["PLATFORM_ADMIN"] : [],
      }),
  });
  const tenant = tenantScopeMiddleware({
    organizationContext: orgs,
    audit: { recordDenied: () => Promise.resolve() },
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    "/api/v1/donations",
    createDonationsRouter({
      uow: h.uow,
      policy,
      now: () => NOW,
      authChain: [token, account, tenant],
      userAuthChain: [token, account],
      tenantScopeChain: [tenant],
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
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (h === undefined) return;
  try {
    // The runtime role cannot delete audit or inbox rows, so this suite removes its own as the migration role.
    const resources = donationIds.map((id) => `donation:${id}`);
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
    await h.mig.query(
      `DELETE FROM donation.inbox WHERE event_id = ANY($1::uuid[])`,
      [eventIds],
    );
  } finally {
    await h.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------- helpers

const deps = () => ({ uow: h.uow, now: () => NOW });
const RUNS = (n: number) => ({ numRuns: n });

interface Seed {
  listing?: string;
  availability?: string;
  reservationId?: string | null;
  version?: number;
  foodName?: string;
  description?: string | null;
  category?: string;
  quantity?: number;
  unit?: string;
}

async function seed(org: string, o: Seed = {}): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  const quantity = o.quantity ?? 10;
  const unit = o.unit ?? "kg";
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, reservation_id, aggregate_version,
        food_name, description, category_code, current_quantity, current_unit_code, original_quantity,
        original_unit_code, collection_deadline_at, published_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, $6, $7, $8, $9, $10, $11, $10, $11, $12,
             '2029-12-30T00:00:00Z', $13, now())`,
    [
      id,
      org,
      o.listing ?? "PUBLISHED",
      o.availability ?? "AVAILABLE",
      o.reservationId ?? null,
      o.version ?? 3,
      o.foodName ?? "Dal",
      o.description === undefined ? "Cooked lentils" : o.description,
      o.category ?? "COOKED",
      quantity,
      unit,
      FUTURE,
      DONOR,
    ],
  );
  return id;
}

function event(
  eventType: string,
  payload: Record<string, unknown>,
  eventId: string = randomUUID(),
): EventEnvelope {
  eventIds.push(eventId);
  return {
    ...CONSUMED_EVENT_FIXTURES.DonationReserved,
    eventId,
    eventType,
    correlationId: `corr-${randomUUID()}`,
    payload,
  };
}

/** Dispatches through the production handler table, the same path the AMQP consumer uses. */
async function consume(e: EventEnvelope): Promise<unknown> {
  const handler = CONSUMER_HANDLERS[e.eventType];
  assert.ok(handler, e.eventType);
  return handler(deps(), e);
}

async function rows(sql: string, ...values: unknown[]) {
  return (await h.mig.query(sql, values)).rows;
}

/** Whole row as JSON, minus the fields a reservation event is allowed to change. */
const content = async (id: string) =>
  (
    await rows(
      `SELECT to_jsonb(d) - 'availability_status' - 'reservation_id' - 'aggregate_version' - 'updated_at' AS c
         FROM donation.donation d WHERE id = $1::uuid`,
      id,
    )
  )[0]?.["c"];
const state = async (id: string) =>
  (
    await rows(
      `SELECT listing_status AS l, availability_status AS a, reservation_id::text AS r, aggregate_version AS v
         FROM donation.donation WHERE id = $1::uuid`,
      id,
    )
  )[0] as { l: string; a: string; r: string | null; v: number };
const inboxCount = async (eventId: string): Promise<number> =>
  Number(
    (
      await rows(
        `SELECT count(*)::int AS n FROM donation.inbox WHERE event_id = $1::uuid AND consumer = 'donation-service'`,
        eventId,
      )
    )[0]?.["n"],
  );

// ------------------------------------------------------------------------------------------ Property 24

describe("Property 24: reservation release returns a Donation to its exact prior content (FR-081)", () => {
  const content24 = fc.record({
    foodName: fc
      .string({ minLength: 1, maxLength: 20 })
      .filter((s) => s.trim().length > 0 && !s.includes("\0")),
    description: fc.option(
      fc.string({ maxLength: 40 }).filter((s) => !s.includes("\0")),
      { nil: null },
    ),
    category: fc.constantFrom("COOKED", "BAKERY"),
    quantity: fc.integer({ min: 1, max: 500 }),
    unit: fc.constantFrom("kg", "portion", "tray"),
    listing: fc.constantFrom("PUBLISHED", "PAUSED"),
    version: fc.integer({ min: 1, max: 50 }),
  });

  test("[Property 24] a matching Cancelled/Expired event restores AVAILABLE with identical content; a different id or a non-RESERVED donation is ignored", async () => {
    await fc.assert(
      fc.asyncProperty(
        content24,
        fc.constantFrom("ReservationCancelled", "ReservationExpired"),
        fc.constantFrom("MATCH", "OTHER_ID", "NOT_RESERVED"),
        async (c, type, mode) => {
          const org = h.newOrganization();
          const reservationId = randomUUID();
          const id = await seed(org, {
            listing: c.listing,
            availability: mode === "NOT_RESERVED" ? "AVAILABLE" : "RESERVED",
            reservationId: mode === "NOT_RESERVED" ? null : reservationId,
            version: c.version,
            foodName: c.foodName,
            description: c.description,
            category: c.category,
            quantity: c.quantity,
            unit: c.unit,
          });
          const beforeContent = await content(id);
          const beforeState = await state(id);

          const result = await consume(
            event(type, {
              donationId: id,
              reservationId: mode === "OTHER_ID" ? randomUUID() : reservationId,
            }),
          );

          assert.deepEqual(await content(id), beforeContent);
          const after = await state(id);
          if (mode === "MATCH") {
            assert.deepEqual(result, {
              outcome: "APPLIED",
              aggregateVersion: c.version + 1,
            });
            assert.equal(after.a, "AVAILABLE");
            assert.equal(after.r, null);
            assert.equal(after.l, c.listing);
          } else {
            assert.equal((result as { outcome: string }).outcome, "IGNORED");
            assert.deepEqual(after, beforeState);
          }
        },
      ),
      RUNS(25),
    );
  });
});

// ------------------------------------------------------------------------------------------ Property 25

describe("Property 25: completion is terminal (FR-082)", () => {
  const MEMBER_ORG_STATUS = {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  } as MembershipCheckResult;

  async function call(
    method: string,
    path: string,
    org: string,
    body: Record<string, unknown>,
  ): Promise<{ status: number; code: unknown }> {
    const response = await fetch(`${baseUrl}/api/v1/donations${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await auth.issueToken({ sub: DONOR })}`,
        "x-active-organization-id": org,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const json = (await response.json()) as { error?: { code?: string } };
    return { status: response.status, code: json.error?.code };
  }

  test("[Property 25] DonationCompleted completes a RESERVED donation; afterwards edit/publish/pause/resume/cancel and DonationReserved are rejected and it is never Reservable", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("PUBLISHED", "PAUSED"),
        fc.integer({ min: 1, max: 30 }),
        fc.boolean(),
        async (listing, version, withReservationId) => {
          const org = h.newOrganization();
          orgs.setMembership(DONOR, org, MEMBER_ORG_STATUS);
          const reservationId = randomUUID();
          const id = await seed(org, {
            listing,
            availability: "RESERVED",
            reservationId,
            version,
          });

          const done = await consume(
            event("DonationCompleted", {
              donationId: id,
              ...(withReservationId ? { reservationId } : {}),
            }),
          );
          assert.deepEqual(done, {
            outcome: "APPLIED",
            aggregateVersion: version + 1,
          });
          // Make the donation otherwise complete, so a rejection can only come from the COMPLETED state.
          await h.mig.query(
            `INSERT INTO donation.donation_location_public (donation_id, approx_lat, approx_lng) VALUES ($1::uuid, 23.0, 72.5)`,
            [id],
          );
          await h.mig.query(
            `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng)
             VALUES ($1::uuid, 'synthetic test address', 23.0001, 72.5001)`,
            [id],
          );
          await h.mig.query(
            `INSERT INTO donation.donor_declaration (donation_id, user_id, declaration_policy_version, donation_version)
             VALUES ($1::uuid, $2, $3, 1)`,
            [id, DONOR, DECLARATION],
          );
          const completed = await state(id);
          assert.equal(completed.a, "COMPLETED");
          const completedContent = await content(id);

          const attempts: [string, string, string, Record<string, unknown>][] =
            [
              [
                "PATCH",
                "",
                "edit",
                {
                  expectedVersion: completed.v,
                  foodName: "Changed",
                  declarationPolicyVersion: DECLARATION,
                },
              ],
              [
                "POST",
                "/publish",
                "publish",
                {
                  expectedVersion: completed.v,
                  declarationPolicyVersion: DECLARATION,
                },
              ],
              ["POST", "/pause", "pause", { expectedVersion: completed.v }],
              ["POST", "/resume", "resume", { expectedVersion: completed.v }],
            ];
          for (const [method, suffix, name, body] of attempts) {
            const res = await call(method, `/${id}${suffix}`, org, body);
            assert.ok(
              res.status >= 400 && res.status < 500,
              `${name} -> ${String(res.status)} ${String(res.code)}`,
            );
            assert.ok(
              [
                "INVALID_STATE_TRANSITION",
                "DONATION_NOT_EDITABLE",
                "EDIT_LOCKED_BY_RESERVATION",
              ].includes(String(res.code)),
              `${name} rejected for the wrong reason: ${String(res.code)}`,
            );
          }

          const reserve = await consume(
            event("DonationReserved", {
              donationId: id,
              reservationId: randomUUID(),
              validatedDonationVersion: completed.v,
            }),
          );
          // The first failing FR-080 condition is reported: a PAUSED listing fails the PUBLISHED check first.
          assert.deepEqual(reserve, {
            outcome: "REJECTED",
            reasonCode:
              listing === "PAUSED" ? "LISTING_NOT_PUBLISHED" : "NOT_AVAILABLE",
          });
          assert.deepEqual(
            await consume(
              event("ReservationCancelled", { donationId: id, reservationId }),
            ),
            { outcome: "IGNORED", reason: "NOT_RESERVED" },
          );

          assert.deepEqual(await state(id), completed);
          assert.deepEqual(await content(id), completedContent);
          const reservable = evaluateReservable({
            listingStatus: completed.l as "PUBLISHED" | "PAUSED",
            availabilityStatus: "COMPLETED",
            activeHolds: [],
            collectionDeadline: new Date(FUTURE),
            now: NOW,
            currentQuantity: 10,
          });
          assert.equal(reservable.reservable, false);
        },
      ),
      RUNS(15),
    );
  });
});

// ------------------------------------------------------------------------------------------ Property 26

describe("Property 26: hold release authority is exactly as declared (FR-087)", () => {
  const ALL_KINDS: HoldKind[] = [
    "ORGANIZATION_SUSPENDED",
    "FOOD_SAFETY_CONCERN",
    "ADMIN_MODERATION",
  ];

  async function release(
    caller: string,
    id: string,
    kind: string,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await fetch(
      `${baseUrl}/api/v1/donations/${id}/holds/${kind}`,
      {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${await auth.issueToken({ sub: caller })}`,
        },
      },
    );
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  }

  const active = async (id: string): Promise<string[]> =>
    (
      await rows(
        `SELECT kind::text AS k FROM donation.donation_hold WHERE donation_id = $1::uuid AND released_at IS NULL`,
        id,
      )
    )
      .map((r) => r["k"] as string)
      .sort();

  async function seedHeld(
    kinds: readonly HoldKind[],
  ): Promise<{ id: string; org: string }> {
    const org = h.newOrganization();
    const id = await seed(org);
    for (const kind of kinds) {
      await h.mig.query(
        `INSERT INTO donation.donation_hold (donation_id, kind) VALUES ($1::uuid, $2)`,
        [id, kind],
      );
    }
    return { id, org };
  }

  test("[Property 26] release succeeds iff the caller is a Platform_Admin (and the kind is admin-releasable and active); the donation is not Reservable while any hold is active", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(ALL_KINDS, { minLength: 1 }),
        fc.constantFrom<HoldKind>(...ALL_KINDS),
        fc.constantFrom(ADMIN, DONOR),
        async (held, target, caller) => {
          const { id } = await seedHeld(held);
          const res = await release(caller, id, target);
          const adminReleasable = target !== "ORGANIZATION_SUSPENDED";
          const shouldSucceed =
            caller === ADMIN && adminReleasable && held.includes(target);

          if (shouldSucceed) {
            assert.equal(res.status, 200);
            const remaining = held.filter((k) => k !== target).sort();
            assert.deepEqual(await active(id), remaining);
            assert.equal(res.body["reservable"], remaining.length === 0);
          } else {
            assert.ok(
              res.status >= 400 && res.status < 500,
              String(res.status),
            );
            if (caller !== ADMIN) assert.equal(res.status, 403);
            assert.deepEqual(await active(id), [...held].sort());
          }
          // With at least one active hold, of any combination, the donation is never reported Reservable.
          const remaining = await active(id);
          const verdict = evaluateReservable({
            listingStatus: "PUBLISHED",
            availabilityStatus: "AVAILABLE",
            activeHolds: remaining as HoldKind[],
            collectionDeadline: new Date(FUTURE),
            now: NOW,
            currentQuantity: 10,
          });
          assert.equal(verdict.reservable, remaining.length === 0);
        },
      ),
      RUNS(25),
    );
  });

  test("[Property 26] IncidentResolved alone never releases a FOOD_SAFETY_CONCERN hold; OrganizationReactivated releases only ORGANIZATION_SUSPENDED", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(ALL_KINDS, { minLength: 1 }),
        fc.boolean(),
        async (held, withFoodSafety) => {
          const kinds =
            withFoodSafety && !held.includes("FOOD_SAFETY_CONCERN")
              ? [...held, "FOOD_SAFETY_CONCERN" as const]
              : held;
          const { id, org } = await seedHeld(kinds);
          const before = [...kinds].sort();

          await consume(
            event("IncidentResolved", {
              incidentId: randomUUID(),
              donationId: id,
            }),
          );
          assert.deepEqual(await active(id), before);

          await consume(
            event("OrganizationReactivated", { organizationId: org }),
          );
          assert.deepEqual(
            await active(id),
            before.filter((k) => k !== "ORGANIZATION_SUSPENDED"),
          );
        },
      ),
      RUNS(20),
    );
  });
});

// ------------------------------------------------------------------------------------------ Property 27

describe("Property 27: event consumption is idempotent and monotonic (FR-089)", () => {
  type Op =
    | { kind: "reserve"; res: 0 | 1; stale: boolean; copies: number }
    | { kind: "cancel" | "expire" | "complete"; res: 0 | 1; copies: number };

  const op: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
      kind: fc.constant("reserve" as const),
      res: fc.constantFrom<0 | 1>(0, 1),
      stale: fc.boolean(),
      copies: fc.integer({ min: 1, max: 3 }),
    }),
    fc.record({
      kind: fc.constantFrom(
        "cancel" as const,
        "expire" as const,
        "complete" as const,
      ),
      res: fc.constantFrom<0 | 1>(0, 1),
      copies: fc.integer({ min: 1, max: 3 }),
    }),
  );

  async function snapshot(id: string) {
    const [hist, rejected] = await Promise.all([
      rows(
        `SELECT count(*)::int AS n FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
        id,
      ),
      rows(
        `SELECT count(*)::int AS n FROM donation.outbox WHERE event_type = 'ReservationRejectedByDonation' AND payload->>'aggregateId' = $1`,
        id,
      ),
    ]);
    return {
      state: await state(id),
      history: hist[0]?.["n"],
      rejections: rejected[0]?.["n"],
    };
  }

  /** Delivers `ops` to a fresh donation, `copies` times each when `redeliver`, once otherwise. */
  async function run(
    ops: readonly Op[],
    res: readonly [string, string],
    redeliver: boolean,
  ) {
    const id = await seed(h.newOrganization());
    let lastVersion = (await state(id)).v;
    for (const o of ops) {
      const current = await state(id);
      const resId = res[o.res];
      const e =
        o.kind === "reserve"
          ? event("DonationReserved", {
              donationId: id,
              reservationId: resId,
              validatedDonationVersion: o.stale
                ? Math.max(1, current.v - 1)
                : current.v,
            })
          : event(
              o.kind === "cancel"
                ? "ReservationCancelled"
                : o.kind === "expire"
                  ? "ReservationExpired"
                  : "DonationCompleted",
              { donationId: id, reservationId: resId },
            );
      const copies = redeliver ? o.copies : 1;
      for (let i = 0; i < copies; i += 1) {
        await consume(e);
        const now = (await state(id)).v;
        assert.ok(now >= lastVersion, "aggregate version never decreases");
        lastVersion = now;
      }
      assert.equal(
        await inboxCount(e.eventId),
        1,
        "inbox records (eventId, consumer) exactly once",
      );
    }
    return snapshot(id);
  }

  test("[Property 27] redelivering events (and stale versions) changes nothing beyond the first application", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(op, { minLength: 1, maxLength: 6 }),
        async (ops) => {
          const res: [string, string] = [randomUUID(), randomUUID()];
          const once = await run(ops, res, false);
          const repeated = await run(ops, res, true);
          assert.deepEqual(repeated, once);
        },
      ),
      RUNS(20),
    );
  });
});
