// PL-004 task 12.1: reservation interplay consumers against the real local Compose PostgreSQL, as donation_rt.
// Validates: FR-080, FR-081, FR-082, FR-089, EVT-007, AC-020, AC-021.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  CONSUMER_HANDLERS,
  createDonationEventHandler,
} from "../../src/messaging/consumers.ts";
import { ConsumedPayloadInvalidError } from "../../src/modules/donation/application/consumer-common.ts";
import { consumeDonationCompleted } from "../../src/modules/donation/application/consume-donation-completed.ts";
import { consumeDonationReserved } from "../../src/modules/donation/application/consume-donation-reserved.ts";
import { consumeReservationReleased } from "../../src/modules/donation/application/consume-reservation-released.ts";
import { CONSUMED_EVENT_FIXTURES } from "../fixtures/consumed-events.ts";
import { createHarness, type Harness } from "./runtime.ts";

let h: Harness;
const donationIds: string[] = [];
const eventIds: string[] = [];

before(async () => {
  h = await createHarness();
});
after(async () => {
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

const NOW = new Date("2030-03-01T12:00:00.000Z");
const FUTURE = "2030-03-01T13:00:00Z";
const deps = () => ({ uow: h.uow, now: () => NOW });

async function seed(
  org: string,
  options: {
    listing?: string;
    availability?: string;
    reservationId?: string | null;
    deadline?: string;
    version?: number;
  } = {},
): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, reservation_id, aggregate_version,
        food_name, description, category_code, current_quantity, current_unit_code, original_quantity,
        original_unit_code, collection_deadline_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, $6, 'Dal', 'Cooked lentils', 'COOKED', 10, 'kg', 10, 'kg',
             $7, 'it-user', now())`,
    [
      id,
      org,
      options.listing ?? "PUBLISHED",
      options.availability ?? "AVAILABLE",
      options.reservationId ?? null,
      options.version ?? 3,
      options.deadline ?? FUTURE,
    ],
  );
  return id;
}

function event(
  eventType: string,
  payload: Record<string, unknown>,
  overrides: Partial<EventEnvelope> = {},
): EventEnvelope {
  const eventId = randomUUID();
  eventIds.push(eventId);
  return {
    ...CONSUMED_EVENT_FIXTURES.DonationReserved,
    eventId,
    eventType,
    correlationId: `corr-${randomUUID()}`,
    payload,
    ...overrides,
  };
}

const reserved = (
  donationId: string,
  reservationId: string,
  version = 3,
  overrides: Partial<EventEnvelope> = {},
) =>
  event(
    "DonationReserved",
    { donationId, reservationId, validatedDonationVersion: version },
    overrides,
  );

async function rows(sql: string, ...values: unknown[]) {
  return (await h.mig.query(sql, values)).rows;
}
const donationRow = async (id: string) =>
  (
    await rows(
      `SELECT availability_status AS a, listing_status AS l, reservation_id::text AS r, aggregate_version AS v,
              food_name, description, category_code, current_quantity::text AS q, current_unit_code, collection_deadline_at
         FROM donation.donation WHERE id = $1::uuid`,
      id,
    )
  )[0];
const inboxCount = async (eventId: string) =>
  (
    await rows(
      `SELECT count(*)::int AS n FROM donation.inbox WHERE event_id = $1::uuid AND consumer = 'donation-service'`,
      eventId,
    )
  )[0]?.["n"];
const rejections = (donationId: string) =>
  rows(
    `SELECT payload FROM donation.outbox
      WHERE event_type = 'ReservationRejectedByDonation' AND payload->>'aggregateId' = $1`,
    donationId,
  );

describe("DonationReserved (FR-080, AC-020)", () => {
  test("reservable donation with the matching version becomes RESERVED with history", async () => {
    const id = await seed(h.newOrganization());
    const reservationId = randomUUID();
    const e = reserved(id, reservationId);

    const result = await consumeDonationReserved(deps(), e);

    assert.deepEqual(result, { outcome: "APPLIED", aggregateVersion: 4 });
    const row = await donationRow(id);
    assert.equal(row?.["a"], "RESERVED");
    assert.equal(row?.["r"], reservationId);
    assert.equal(row?.["v"], 4);
    assert.equal(row?.["l"], "PUBLISHED");
    assert.deepEqual(
      await rows(
        `SELECT from_availability_status AS f, to_availability_status AS t, actor_user_id AS a
           FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
        id,
      ),
      [{ f: "AVAILABLE", t: "RESERVED", a: "reservation-service" }],
    );
    assert.equal(await inboxCount(e.eventId), 1);
    assert.equal((await rejections(id)).length, 0);
  });

  const rejectCases: {
    name: string;
    options: Parameters<typeof seed>[1];
    version?: number;
    reason: string;
    hold?: boolean;
  }[] = [
    {
      name: "stale version",
      options: {},
      version: 2,
      reason: "VERSION_MISMATCH",
    },
    {
      name: "not published",
      options: { listing: "PAUSED" },
      reason: "LISTING_NOT_PUBLISHED",
    },
    {
      name: "already reserved by another reservation",
      options: { availability: "RESERVED", reservationId: randomUUID() },
      reason: "NOT_AVAILABLE",
    },
    { name: "active hold", options: {}, reason: "ACTIVE_HOLD", hold: true },
    {
      name: "deadline passed",
      options: { deadline: "2030-03-01T12:00:00Z" },
      reason: "DEADLINE_PASSED",
    },
  ];
  for (const c of rejectCases) {
    test(`rejects with ${c.reason} (${c.name}), changes nothing and emits ReservationRejectedByDonation`, async () => {
      const id = await seed(h.newOrganization(), c.options);
      if (c.hold) {
        await h.mig.query(
          `INSERT INTO donation.donation_hold (donation_id, kind) VALUES ($1::uuid, 'ADMIN_MODERATION')`,
          [id],
        );
      }
      const before = await donationRow(id);
      const reservationId = randomUUID();
      const e = reserved(id, reservationId, c.version);

      const result = await consumeDonationReserved(deps(), e);

      assert.deepEqual(result, { outcome: "REJECTED", reasonCode: c.reason });
      assert.deepEqual(await donationRow(id), before);
      const out = await rows(
        `SELECT payload FROM donation.outbox
          WHERE event_type = 'ReservationRejectedByDonation' AND payload->>'aggregateId' = $1`,
        id,
      );
      assert.equal(out.length, 1);
      const envelope = out[0]?.["payload"] as EventEnvelope;
      assert.deepEqual(envelope.payload, {
        donationId: id,
        reservationId,
        aggregateVersion: before?.["v"],
        reasonCode: c.reason,
      });
      assert.equal(envelope.correlationId, e.correlationId);
      assert.equal(envelope.causationId, e.eventId);
      assert.equal(await inboxCount(e.eventId), 1);
      assert.equal(
        (
          await rows(
            `SELECT count(*)::int AS n FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
            id,
          )
        )[0]?.["n"],
        0,
      );
    });
  }

  test("a replayed event (same eventId) has no second effect", async () => {
    const id = await seed(h.newOrganization());
    const e = reserved(id, randomUUID());
    assert.equal((await consumeDonationReserved(deps(), e)).outcome, "APPLIED");
    assert.deepEqual(await consumeDonationReserved(deps(), e), {
      outcome: "IGNORED",
      reason: "DUPLICATE",
    });
    assert.equal((await donationRow(id))?.["v"], 4);
    assert.equal(await inboxCount(e.eventId), 1);
  });

  test("a redelivery with a new eventId for the already-applied reservation is ignored", async () => {
    const id = await seed(h.newOrganization());
    const reservationId = randomUUID();
    await consumeDonationReserved(deps(), reserved(id, reservationId));
    assert.deepEqual(
      await consumeDonationReserved(deps(), reserved(id, reservationId)),
      { outcome: "IGNORED", reason: "ALREADY_APPLIED" },
    );
    assert.equal((await rejections(id)).length, 0);
    assert.equal((await donationRow(id))?.["v"], 4);
  });

  test("two simultaneous reservations for one donation: exactly one is applied", async () => {
    const id = await seed(h.newOrganization());
    const a = randomUUID();
    const b = randomUUID();
    const results = await Promise.all([
      consumeDonationReserved(deps(), reserved(id, a)),
      consumeDonationReserved(deps(), reserved(id, b)),
    ]);
    assert.deepEqual(results.map((r) => r.outcome).sort(), [
      "APPLIED",
      "REJECTED",
    ]);
    const row = await donationRow(id);
    assert.equal(row?.["a"], "RESERVED");
    assert.ok(row?.["r"] === a || row?.["r"] === b);
    assert.equal((await rejections(id)).length, 1);
  });

  test("unknown donation and unsupported schema version are ignored", async () => {
    assert.deepEqual(
      await consumeDonationReserved(
        deps(),
        reserved(randomUUID(), randomUUID()),
      ),
      { outcome: "IGNORED", reason: "UNKNOWN_DONATION" },
    );
    const id = await seed(h.newOrganization());
    const v2 = reserved(id, randomUUID(), 3, { schemaVersion: 2 });
    assert.deepEqual(await consumeDonationReserved(deps(), v2), {
      outcome: "IGNORED",
      reason: "UNSUPPORTED_SCHEMA_VERSION",
    });
    assert.equal((await donationRow(id))?.["a"], "AVAILABLE");
  });

  test("an invalid payload throws and leaves no inbox row", async () => {
    const e = event("DonationReserved", { donationId: "not-a-uuid" });
    await assert.rejects(
      consumeDonationReserved(deps(), e),
      ConsumedPayloadInvalidError,
    );
    assert.equal(await inboxCount(e.eventId), 0);
  });
});

describe("ReservationCancelled / ReservationExpired (FR-081, AC-021)", () => {
  for (const type of ["ReservationCancelled", "ReservationExpired"]) {
    test(`${type} with the matching id returns to AVAILABLE with content unchanged`, async () => {
      const reservationId = randomUUID();
      const id = await seed(h.newOrganization(), {
        availability: "RESERVED",
        reservationId,
        version: 4,
      });
      const before = await donationRow(id);
      const e = event(type, { donationId: id, reservationId });

      const result = await consumeReservationReleased(deps(), e);

      assert.deepEqual(result, { outcome: "APPLIED", aggregateVersion: 5 });
      const after = await donationRow(id);
      assert.deepEqual(
        { ...after, a: before?.["a"], r: before?.["r"], v: before?.["v"] },
        before,
        "only availability, reservation id and version change",
      );
      assert.equal(after?.["a"], "AVAILABLE");
      assert.equal(after?.["r"], null);
      assert.equal(after?.["v"], 5);
      assert.deepEqual(
        await rows(
          `SELECT from_availability_status AS f, to_availability_status AS t, reason_code AS r
             FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
          id,
        ),
        [
          {
            f: "RESERVED",
            t: "AVAILABLE",
            r:
              type === "ReservationCancelled"
                ? "RESERVATION_CANCELLED"
                : "RESERVATION_EXPIRED",
          },
        ],
      );
      assert.equal(await inboxCount(e.eventId), 1);
    });
  }

  test("a different reservation id is ignored and changes nothing", async () => {
    const stored = randomUUID();
    const id = await seed(h.newOrganization(), {
      availability: "RESERVED",
      reservationId: stored,
    });
    const before = await donationRow(id);
    const e = event("ReservationCancelled", {
      donationId: id,
      reservationId: randomUUID(),
    });
    assert.deepEqual(await consumeReservationReleased(deps(), e), {
      outcome: "IGNORED",
      reason: "RESERVATION_MISMATCH",
    });
    assert.deepEqual(await donationRow(id), before);
    assert.equal(await inboxCount(e.eventId), 1);
  });

  test("a donation that is not RESERVED is ignored, and a replay has no second effect", async () => {
    const available = await seed(h.newOrganization());
    assert.deepEqual(
      await consumeReservationReleased(
        deps(),
        event("ReservationExpired", {
          donationId: available,
          reservationId: randomUUID(),
        }),
      ),
      { outcome: "IGNORED", reason: "NOT_RESERVED" },
    );

    const reservationId = randomUUID();
    const id = await seed(h.newOrganization(), {
      availability: "RESERVED",
      reservationId,
    });
    const e = event("ReservationCancelled", { donationId: id, reservationId });
    await consumeReservationReleased(deps(), e);
    assert.deepEqual(await consumeReservationReleased(deps(), e), {
      outcome: "IGNORED",
      reason: "DUPLICATE",
    });
    assert.equal((await donationRow(id))?.["v"], 4);
  });
});

describe("DonationCompleted (FR-082, AC-021)", () => {
  test("a RESERVED donation becomes COMPLETED and stays terminal", async () => {
    const reservationId = randomUUID();
    const id = await seed(h.newOrganization(), {
      availability: "RESERVED",
      reservationId,
    });
    const e = event("DonationCompleted", { donationId: id, reservationId });

    assert.equal(
      (await consumeDonationCompleted(deps(), e)).outcome,
      "APPLIED",
    );
    assert.equal((await donationRow(id))?.["a"], "COMPLETED");
    assert.equal(await inboxCount(e.eventId), 1);

    // Later events cannot move a COMPLETED donation.
    assert.deepEqual(
      await consumeReservationReleased(
        deps(),
        event("ReservationCancelled", { donationId: id, reservationId }),
      ),
      { outcome: "IGNORED", reason: "NOT_RESERVED" },
    );
    const second = await consumeDonationReserved(
      deps(),
      reserved(id, randomUUID(), 4),
    );
    assert.deepEqual(second, {
      outcome: "REJECTED",
      reasonCode: "NOT_AVAILABLE",
    });
    assert.equal((await donationRow(id))?.["a"], "COMPLETED");
  });

  test("DonationReserved alone never completes, and a non-RESERVED donation is ignored", async () => {
    const id = await seed(h.newOrganization());
    await consumeDonationReserved(deps(), reserved(id, randomUUID()));
    assert.equal((await donationRow(id))?.["a"], "RESERVED");

    const available = await seed(h.newOrganization());
    assert.deepEqual(
      await consumeDonationCompleted(
        deps(),
        event("DonationCompleted", { donationId: available }),
      ),
      { outcome: "IGNORED", reason: "NOT_RESERVED" },
    );
  });
});

describe("consumer wiring (EVT-007)", () => {
  test("the handler dispatches by event type, ignores unknown types and propagates the correlation id", async () => {
    assert.deepEqual(Object.keys(CONSUMER_HANDLERS).sort(), [
      "DonationCompleted",
      "DonationReserved",
      "IncidentOpened",
      "IncidentResolved",
      "OrganizationReactivated",
      "OrganizationSuspended",
      "ReservationCancelled",
      "ReservationExpired",
    ]);
    const logs: Record<string, unknown>[] = [];
    const logger = {
      info: (_m: string, f?: Record<string, unknown>) =>
        void logs.push(f ?? {}),
      debug: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      child: () => logger,
    };
    const handle = createDonationEventHandler({ ...deps(), logger });

    const id = await seed(h.newOrganization(), { listing: "PAUSED" });
    const e = reserved(id, randomUUID());
    await handle(e);
    const unknown = event("SomethingElse", {});
    await handle(unknown);

    assert.equal(logs.length, 2);
    assert.equal(logs[0]?.["correlationId"], e.correlationId);
    assert.equal(logs[0]?.["outcome"], "REJECTED");
    assert.equal(logs[1]?.["eventType"], "SomethingElse");
    assert.equal(await inboxCount(unknown.eventId), 0);
    const out = (await rejections(id))[0]?.["payload"] as EventEnvelope;
    assert.equal(out.correlationId, e.correlationId);
  });
});

describe("task 12.3 additions: precedence, terminal listings, out-of-order delivery (FR-080 to FR-082, AC-020, AC-021, AC-030)", () => {
  for (const listing of ["DRAFT", "CANCELLED", "EXPIRED"]) {
    test(`a ${listing} listing rejects with LISTING_NOT_PUBLISHED and changes nothing`, async () => {
      const id = await seed(h.newOrganization(), { listing });
      const before = await donationRow(id);
      assert.deepEqual(
        await consumeDonationReserved(deps(), reserved(id, randomUUID())),
        { outcome: "REJECTED", reasonCode: "LISTING_NOT_PUBLISHED" },
      );
      assert.deepEqual(await donationRow(id), before);
    });
  }

  test("the reason code follows the fixed precedence when several checks fail", async () => {
    // Paused + active hold + stale version: the reservability reason wins over VERSION_MISMATCH.
    const paused = await seed(h.newOrganization(), { listing: "PAUSED" });
    await h.mig.query(
      `INSERT INTO donation.donation_hold (donation_id, kind) VALUES ($1::uuid, 'ADMIN_MODERATION')`,
      [paused],
    );
    assert.deepEqual(
      await consumeDonationReserved(deps(), reserved(paused, randomUUID(), 1)),
      { outcome: "REJECTED", reasonCode: "LISTING_NOT_PUBLISHED" },
    );
    // Published + hold + stale version: ACTIVE_HOLD wins over VERSION_MISMATCH.
    const held = await seed(h.newOrganization());
    await h.mig.query(
      `INSERT INTO donation.donation_hold (donation_id, kind) VALUES ($1::uuid, 'FOOD_SAFETY_CONCERN')`,
      [held],
    );
    assert.deepEqual(
      await consumeDonationReserved(deps(), reserved(held, randomUUID(), 1)),
      { outcome: "REJECTED", reasonCode: "ACTIVE_HOLD" },
    );
  });

  test("an out-of-order release before the reservation is ignored, and the reservation then applies once", async () => {
    const id = await seed(h.newOrganization());
    const reservationId = randomUUID();
    assert.deepEqual(
      await consumeReservationReleased(
        deps(),
        event("ReservationCancelled", { donationId: id, reservationId }),
      ),
      { outcome: "IGNORED", reason: "NOT_RESERVED" },
    );
    assert.equal((await donationRow(id))?.["v"], 3);
    assert.equal(
      (await consumeDonationReserved(deps(), reserved(id, reservationId)))
        .outcome,
      "APPLIED",
    );
    assert.equal((await donationRow(id))?.["a"], "RESERVED");
  });

  test("a stale DonationReserved delivered after the release is rejected and cannot re-reserve", async () => {
    const id = await seed(h.newOrganization());
    const reservationId = randomUUID();
    await consumeDonationReserved(deps(), reserved(id, reservationId));
    await consumeReservationReleased(
      deps(),
      event("ReservationCancelled", { donationId: id, reservationId }),
    );
    const settled = await donationRow(id);
    assert.equal(settled?.["a"], "AVAILABLE");
    assert.equal(settled?.["v"], 5);

    // Same reservation, older validated version, new eventId (redelivery from the broker).
    assert.deepEqual(
      await consumeDonationReserved(deps(), reserved(id, reservationId, 3)),
      { outcome: "REJECTED", reasonCode: "VERSION_MISMATCH" },
    );
    assert.deepEqual(await donationRow(id), settled);
  });

  test("the release carries no content change even after a completed donation, and COMPLETED ignores a second completion", async () => {
    const reservationId = randomUUID();
    const id = await seed(h.newOrganization(), {
      availability: "RESERVED",
      reservationId,
    });
    await consumeDonationCompleted(
      deps(),
      event("DonationCompleted", { donationId: id, reservationId }),
    );
    const done = await donationRow(id);
    assert.deepEqual(
      await consumeDonationCompleted(
        deps(),
        event("DonationCompleted", { donationId: id, reservationId }),
      ),
      { outcome: "IGNORED", reason: "NOT_RESERVED" },
    );
    assert.deepEqual(await donationRow(id), done);
  });

  test("correlationId and causationId propagate into the emitted ReservationRejectedByDonation", async () => {
    const id = await seed(h.newOrganization(), { listing: "PAUSED" });
    const e = reserved(id, randomUUID());
    await createDonationEventHandler(deps())(e);
    const out = (await rejections(id))[0]?.["payload"] as EventEnvelope;
    assert.equal(out.correlationId, e.correlationId);
    assert.equal(out.causationId, e.eventId);
  });
});
