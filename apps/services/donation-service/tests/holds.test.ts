// PL-004 task 12.2: Hold placement and release through consumers and Platform_Admin routes, against the real
// local Compose PostgreSQL as donation_rt. Validates: FR-083 to FR-088, FS-025, AC-022, AC-023.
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
import {
  CONSUMER_HANDLERS,
  createDonationEventHandler,
} from "../src/messaging/consumers.ts";
import { StubOrganizationContextClient } from "../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import { accountStatusMiddleware } from "../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../src/modules/donation/presentation/routers/donations.router.ts";
import { CONSUMED_EVENT_FIXTURES } from "./fixtures/consumed-events.ts";
import { createHarness, type Harness } from "./integration/runtime.ts";

const ADMIN = "00000000-0000-4000-8000-0000000000f1";
const DONOR = "00000000-0000-4000-8000-0000000000f2";
const NOW = new Date("2030-01-01T00:00:00.000Z");
const FUTURE = "2030-03-01T00:00:00Z";

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
const donationIds: string[] = [];
const eventIds: string[] = [];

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
      policy: { listDefaultLimit: 2, listMaxLimit: 3 },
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

const deps = () => ({ uow: h.uow, now: () => NOW });

async function seed(
  org: string,
  options: {
    listing?: string;
    availability?: string;
    reservationId?: string | null;
  } = {},
): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, reservation_id, aggregate_version,
        food_name, category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, published_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, 3, 'Dal', 'COOKED', 10, 'kg', 10, 'kg', $6, now(), 'it-user', now())`,
    [
      id,
      org,
      options.listing ?? "PUBLISHED",
      options.availability ?? "AVAILABLE",
      options.reservationId ?? null,
      FUTURE,
    ],
  );
  return id;
}

function event(
  base: EventEnvelope,
  payload: Record<string, unknown>,
): EventEnvelope {
  const eventId = randomUUID();
  eventIds.push(eventId);
  return {
    ...base,
    eventId,
    correlationId: `corr-${randomUUID()}`,
    payload,
  };
}

const suspended = (organizationId: string) =>
  event(CONSUMED_EVENT_FIXTURES.OrganizationSuspended, { organizationId });
const reactivated = (organizationId: string) =>
  event(CONSUMED_EVENT_FIXTURES.OrganizationReactivated, { organizationId });
const incident = (
  base: EventEnvelope,
  donationId: string,
  incidentId = randomUUID(),
) => event(base, { incidentId, donationId });

async function rows(sql: string, ...values: unknown[]) {
  return (await h.mig.query(sql, values)).rows;
}
const activeHolds = async (id: string): Promise<string[]> =>
  (
    await rows(
      `SELECT kind::text AS k FROM donation.donation_hold WHERE donation_id = $1::uuid AND released_at IS NULL`,
      id,
    )
  )
    .map((r) => r["k"] as string)
    .sort();
const donationRow = async (id: string) =>
  (
    await rows(
      `SELECT listing_status AS l, availability_status AS a, aggregate_version AS v, reservation_id::text AS r
         FROM donation.donation WHERE id = $1::uuid`,
      id,
    )
  )[0];
const emitted = (id: string, type: string) =>
  rows(
    `SELECT payload FROM donation.outbox WHERE event_type = $1 AND payload->>'aggregateId' = $2`,
    type,
    id,
  );
const historyReasons = async (id: string): Promise<string[]> =>
  (
    await rows(
      `SELECT reason_code AS r FROM donation.donation_status_history WHERE donation_id = $1::uuid ORDER BY occurred_at, id`,
      id,
    )
  ).map((r) => r["r"] as string);

describe("OrganizationSuspended and OrganizationReactivated (FR-083, FR-084, AC-022)", () => {
  test("registered in CONSUMER_HANDLERS", () => {
    for (const type of [
      "OrganizationSuspended",
      "OrganizationReactivated",
      "IncidentOpened",
      "IncidentResolved",
    ]) {
      assert.equal(typeof CONSUMER_HANDLERS[type], "function", type);
    }
  });

  test("suspension holds every published or paused donation once, independent of Listing_Status", async () => {
    const org = h.newOrganization();
    const other = h.newOrganization();
    const reservationId = randomUUID();
    const published = await seed(org);
    const paused = await seed(org, { listing: "PAUSED" });
    const reserved = await seed(org, {
      availability: "RESERVED",
      reservationId,
    });
    const draft = await seed(org, { listing: "DRAFT" });
    const cancelled = await seed(org, { listing: "CANCELLED" });
    const elsewhere = await seed(other);

    const ev = suspended(org);
    const handle = createDonationEventHandler(deps());
    await handle(ev);

    for (const id of [published, paused, reserved]) {
      assert.deepEqual(await activeHolds(id), ["ORGANIZATION_SUSPENDED"], id);
      const hold = (await emitted(id, "DonationPaused"))[0]?.["payload"] as {
        correlationId: string;
        causationId: string;
        payload: Record<string, unknown>;
      };
      assert.equal(hold.payload["pauseKind"], "HOLD");
      assert.equal(hold.payload["holdKind"], "ORGANIZATION_SUSPENDED");
      assert.equal(hold.payload["reservable"], false);
      assert.equal(hold.correlationId, ev.correlationId);
      assert.equal(hold.causationId, ev.eventId);
      assert.equal((await emitted(id, "DonationPaused")).length, 1);
    }
    for (const id of [draft, cancelled, elsewhere]) {
      assert.deepEqual(await activeHolds(id), [], id);
    }
    // Status is untouched, the reservation is kept, and the version moved.
    assert.deepEqual(await donationRow(published), {
      l: "PUBLISHED",
      a: "AVAILABLE",
      v: 4,
      r: null,
    });
    assert.deepEqual(await donationRow(paused), {
      l: "PAUSED",
      a: "AVAILABLE",
      v: 4,
      r: null,
    });
    assert.deepEqual(await donationRow(reserved), {
      l: "PUBLISHED",
      a: "RESERVED",
      v: 4,
      r: reservationId,
    });

    // Replay: one inbox row, no second hold, no second event.
    await handle(ev);
    assert.equal((await emitted(published, "DonationPaused")).length, 1);
    assert.equal((await donationRow(published))?.["v"], 4);
    assert.equal(
      (
        await rows(
          `SELECT count(*)::int AS n FROM donation.inbox WHERE event_id = $1::uuid`,
          ev.eventId,
        )
      )[0]?.["n"],
      1,
    );
  });

  test("reactivation releases only the ORGANIZATION_SUSPENDED hold and reports Reservable changes", async () => {
    const org = h.newOrganization();
    const plain = await seed(org);
    const flagged = await seed(org);
    const pausedByDonor = await seed(org, { listing: "PAUSED" });
    await createDonationEventHandler(deps())(suspended(org));
    // A food-safety hold arrives on one donation while the organization is suspended.
    await createDonationEventHandler(deps())(
      incident(CONSUMED_EVENT_FIXTURES.IncidentOpened, flagged),
    );
    assert.deepEqual(await activeHolds(flagged), [
      "FOOD_SAFETY_CONCERN",
      "ORGANIZATION_SUSPENDED",
    ]);

    const ev = reactivated(org);
    const handle = createDonationEventHandler(deps());
    await handle(ev);

    assert.deepEqual(await activeHolds(plain), []);
    assert.deepEqual(await activeHolds(flagged), ["FOOD_SAFETY_CONCERN"]);
    assert.deepEqual(await activeHolds(pausedByDonor), []);

    const updated = (await emitted(plain, "DonationUpdated"))[0]?.[
      "payload"
    ] as { correlationId: string; payload: Record<string, unknown> };
    assert.equal(updated.payload["reservable"], true);
    assert.equal(updated.correlationId, ev.correlationId);
    // Still on hold, and donor-paused: Reservable did not change, so no event.
    assert.equal((await emitted(flagged, "DonationUpdated")).length, 0);
    assert.equal((await emitted(pausedByDonor, "DonationUpdated")).length, 0);
    assert.equal((await donationRow(pausedByDonor))?.["l"], "PAUSED");

    // Replay changes nothing.
    await handle(ev);
    assert.equal((await emitted(plain, "DonationUpdated")).length, 1);
  });
});

describe("IncidentOpened and IncidentResolved (FR-085, FR-087, AC-023)", () => {
  test("opened places FOOD_SAFETY_CONCERN and emits DonationPaused; resolved never releases", async () => {
    const id = await seed(h.newOrganization());
    const handle = createDonationEventHandler(deps());
    const opened = incident(CONSUMED_EVENT_FIXTURES.IncidentOpened, id);
    await handle(opened);

    assert.deepEqual(await activeHolds(id), ["FOOD_SAFETY_CONCERN"]);
    assert.deepEqual(await donationRow(id), {
      l: "PUBLISHED",
      a: "AVAILABLE",
      v: 4,
      r: null,
    });
    const paused = (await emitted(id, "DonationPaused"))[0]?.["payload"] as {
      correlationId: string;
      payload: Record<string, unknown>;
    };
    assert.equal(paused.payload["holdKind"], "FOOD_SAFETY_CONCERN");
    assert.equal(paused.correlationId, opened.correlationId);

    const version = (await donationRow(id))?.["v"];
    const resolved = incident(CONSUMED_EVENT_FIXTURES.IncidentResolved, id);
    await handle(resolved);
    await handle(resolved);

    assert.deepEqual(await activeHolds(id), ["FOOD_SAFETY_CONCERN"]);
    assert.equal((await donationRow(id))?.["v"], version);
    const reasons = await historyReasons(id);
    assert.equal(
      reasons.filter((r) => r === "INCIDENT_RESOLVED").length,
      1,
      "resolution recorded once in history",
    );
    assert.equal((await emitted(id, "DonationUpdated")).length, 0);
  });

  test("a second Hold kind is placed without a second DonationPaused; unknown donation is ignored", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    const handle = createDonationEventHandler(deps());
    await handle(suspended(org));
    await handle(incident(CONSUMED_EVENT_FIXTURES.IncidentOpened, id));
    assert.deepEqual(await activeHolds(id), [
      "FOOD_SAFETY_CONCERN",
      "ORGANIZATION_SUSPENDED",
    ]);
    assert.equal((await emitted(id, "DonationPaused")).length, 1);

    const outcome = await CONSUMER_HANDLERS["IncidentOpened"]?.(
      deps(),
      incident(CONSUMED_EVENT_FIXTURES.IncidentOpened, randomUUID()),
    );
    assert.deepEqual(outcome, {
      outcome: "IGNORED",
      reason: "UNKNOWN_DONATION",
    });
  });
});

describe("Platform_Admin moderation routes (FR-086, FR-087, FS-025, AC-023)", () => {
  async function call(
    method: "POST" | "DELETE",
    path: string,
    user: string,
    body?: unknown,
  ) {
    const response = await fetch(`${baseUrl}/api/v1/donations${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const raw = await response.text();
    return {
      status: response.status,
      cacheControl: response.headers.get("cache-control"),
      body: (raw.length === 0 ? {} : JSON.parse(raw)) as Record<
        string,
        unknown
      >,
    };
  }

  test("admin places and releases a hold, audited under the admin identity", async () => {
    const org = h.newOrganization();
    const id = await seed(org);

    const placed = await call("POST", `/${id}/holds`, ADMIN, {
      reasonCode: "POLICY_REVIEW",
    });
    assert.equal(placed.status, 200);
    assert.equal(placed.cacheControl, "no-store");
    assert.deepEqual(await activeHolds(id), ["ADMIN_MODERATION"]);
    assert.equal((await donationRow(id))?.["l"], "PUBLISHED");
    const paused = (await emitted(id, "DonationPaused"))[0]?.["payload"] as {
      payload: Record<string, unknown>;
    };
    assert.equal(paused.payload["holdKind"], "ADMIN_MODERATION");
    assert.equal(paused.payload["reservable"], false);
    const audit = await rows(
      `SELECT actor FROM donation.audit_event WHERE resource = $1 AND action = 'HOLD_PLACED'`,
      `donation:${id}`,
    );
    assert.equal(audit[0]?.["actor"], ADMIN);

    // Placing the same kind twice is an invalid transition.
    const again = await call("POST", `/${id}/holds`, ADMIN, {
      reasonCode: "POLICY_REVIEW",
    });
    assert.equal(again.status, 409);

    const released = await call(
      "DELETE",
      `/${id}/holds/ADMIN_MODERATION`,
      ADMIN,
    );
    assert.equal(released.status, 200);
    assert.deepEqual(await activeHolds(id), []);
    const updated = (await emitted(id, "DonationUpdated"))[0]?.["payload"] as {
      payload: Record<string, unknown>;
    };
    assert.equal(updated.payload["reservable"], true);
    const releaseAudit = await rows(
      `SELECT actor FROM donation.audit_event WHERE resource = $1 AND action = 'HOLD_RELEASED'`,
      `donation:${id}`,
    );
    assert.equal(releaseAudit[0]?.["actor"], ADMIN);
  });

  test("a non-admin cannot place or release; the hold stays active (FS-025)", async () => {
    const org = h.newOrganization();
    orgs.setMembership(DONOR, org, {
      active: true,
      role: "DONOR_ADMIN",
      organizationStatus: "VERIFIED",
    });
    const id = await seed(org);
    await createDonationEventHandler(deps())(
      incident(CONSUMED_EVENT_FIXTURES.IncidentOpened, id),
    );

    const place = await call("POST", `/${id}/holds`, DONOR, {
      reasonCode: "POLICY_REVIEW",
    });
    const release = await call(
      "DELETE",
      `/${id}/holds/FOOD_SAFETY_CONCERN`,
      DONOR,
    );
    assert.equal(place.status, 403);
    assert.equal(release.status, 403);
    assert.deepEqual(await activeHolds(id), ["FOOD_SAFETY_CONCERN"]);

    // The admin can release the food-safety hold, and the donation is Reservable again.
    const ok = await call("DELETE", `/${id}/holds/FOOD_SAFETY_CONCERN`, ADMIN);
    assert.equal(ok.status, 200);
    assert.equal(ok.body["reservable"], true);
  });

  test("admin cannot release ORGANIZATION_SUSPENDED by hand, and an unknown donation is NOT_FOUND", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    await createDonationEventHandler(deps())(suspended(org));
    const bad = await call(
      "DELETE",
      `/${id}/holds/ORGANIZATION_SUSPENDED`,
      ADMIN,
    );
    assert.equal(bad.status, 400);
    assert.deepEqual(await activeHolds(id), ["ORGANIZATION_SUSPENDED"]);

    const missing = await call("POST", `/${randomUUID()}/holds`, ADMIN, {
      reasonCode: "POLICY_REVIEW",
    });
    assert.equal(missing.status, 404);
    const empty = await call("DELETE", `/${id}/holds/ADMIN_MODERATION`, ADMIN);
    assert.equal(empty.status, 409);
  });
});

describe("task 12.3 additions: scoping, replay and out-of-order delivery (FR-083 to FR-088, AC-022, AC-023)", () => {
  test("reactivating one organization does not release another organization's suspension hold", async () => {
    const a = h.newOrganization();
    const b = h.newOrganization();
    const ofA = await seed(a);
    const ofB = await seed(b);
    const handle = createDonationEventHandler(deps());
    await handle(suspended(a));
    await handle(suspended(b));
    await handle(reactivated(a));
    assert.deepEqual(await activeHolds(ofA), []);
    assert.deepEqual(await activeHolds(ofB), ["ORGANIZATION_SUSPENDED"]);
  });

  test("reactivation arriving before suspension has no effect, and the later suspension still holds", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    const handle = createDonationEventHandler(deps());
    await handle(reactivated(org));
    assert.deepEqual(await activeHolds(id), []);
    assert.equal((await donationRow(id))?.["v"], 3);
    assert.equal((await emitted(id, "DonationUpdated")).length, 0);
    await handle(suspended(org));
    assert.deepEqual(await activeHolds(id), ["ORGANIZATION_SUSPENDED"]);
  });

  test("a replayed IncidentOpened and an IncidentResolved received first cause no duplicate effect or release", async () => {
    const id = await seed(h.newOrganization());
    const handle = createDonationEventHandler(deps());
    await handle(incident(CONSUMED_EVENT_FIXTURES.IncidentResolved, id));
    assert.deepEqual(await activeHolds(id), []);

    const opened = incident(CONSUMED_EVENT_FIXTURES.IncidentOpened, id);
    await handle(opened);
    await handle(opened);
    assert.deepEqual(await activeHolds(id), ["FOOD_SAFETY_CONCERN"]);
    assert.equal((await emitted(id, "DonationPaused")).length, 1);
    const version = (await donationRow(id))?.["v"];

    await handle(incident(CONSUMED_EVENT_FIXTURES.IncidentResolved, id));
    assert.deepEqual(await activeHolds(id), ["FOOD_SAFETY_CONCERN"]);
    assert.equal((await donationRow(id))?.["v"], version);
  });

  test("a replayed OrganizationSuspended after reactivation does not re-place the hold from the old event", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    const handle = createDonationEventHandler(deps());
    const sus = suspended(org);
    await handle(sus);
    await handle(reactivated(org));
    await handle(sus);
    assert.deepEqual(await activeHolds(id), []);
  });
});
