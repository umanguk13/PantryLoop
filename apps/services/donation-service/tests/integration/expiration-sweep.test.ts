// PL-004 task 9.2: expiration sweep against the real local Compose PostgreSQL, as donation_rt.
// Validates: FR-068, FR-070, AC-018.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { runExpirationSweep } from "../../src/modules/donation/application/run-expiration-sweep.ts";
import { createHarness, type Harness } from "./runtime.ts";

let h: Harness;
const donationIds: string[] = [];

before(async () => {
  h = await createHarness();
});
after(async () => {
  if (h === undefined) return;
  try {
    // The runtime role cannot delete audit rows, so remove this suite's rows as the migration role.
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
  } finally {
    await h.cleanup();
  }
});

const NOW = new Date("2030-03-01T12:00:00.000Z");
const PAST = "2030-03-01T11:00:00Z";
const FUTURE = "2030-03-01T13:00:00Z";

async function seed(
  org: string,
  options: {
    listing?: string;
    availability?: string;
    deadline?: string | null;
  } = {},
): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, 1, 'Dal', 'COOKED', 10, 'kg', 10, 'kg', $5, 'it-user', now())`,
    [
      id,
      org,
      options.listing ?? "PUBLISHED",
      options.availability ?? "AVAILABLE",
      options.deadline === undefined ? PAST : options.deadline,
    ],
  );
  return id;
}

async function one(sql: string, ...values: unknown[]) {
  return (await h.mig.query(sql, values)).rows;
}

const sweep = (org: string, batchSize?: number) =>
  runExpirationSweep({
    uow: h.uow,
    now: () => NOW,
    donorOrganizationId: org,
    ...(batchSize === undefined ? {} : { batchSize }),
  });

describe("expiration sweep (FR-068, FR-070, AC-018)", () => {
  test("expires PUBLISHED and PAUSED AVAILABLE donations past the deadline and leaves the rest", async () => {
    const org = h.newOrganization();
    const published = await seed(org);
    const paused = await seed(org, { listing: "PAUSED" });
    const atDeadline = await seed(org, { deadline: NOW.toISOString() });
    const future = await seed(org, { deadline: FUTURE });
    const reserved = await seed(org, { availability: "RESERVED" });
    const draft = await seed(org, { listing: "DRAFT" });
    const cancelled = await seed(org, { listing: "CANCELLED" });

    const result = await sweep(org);

    assert.deepEqual(
      [...result.expiredIds].sort(),
      [published, paused, atDeadline].sort(),
    );
    assert.deepEqual(result.failedIds, []);
    const status = async (id: string) =>
      (
        await one(
          `SELECT listing_status AS s, aggregate_version AS v FROM donation.donation WHERE id = $1::uuid`,
          id,
        )
      )[0];
    assert.deepEqual(await status(published), { s: "EXPIRED", v: 2 });
    assert.deepEqual(await status(paused), { s: "EXPIRED", v: 2 });
    assert.deepEqual(await status(future), { s: "PUBLISHED", v: 1 });
    assert.deepEqual(await status(reserved), { s: "PUBLISHED", v: 1 });
    assert.deepEqual(await status(draft), { s: "DRAFT", v: 1 });
    assert.deepEqual(await status(cancelled), { s: "CANCELLED", v: 1 });

    assert.deepEqual(
      await one(
        `SELECT from_listing_status AS f, to_listing_status AS t, actor_user_id AS a, reason_code AS r
           FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
        paused,
      ),
      [
        {
          f: "PAUSED",
          t: "EXPIRED",
          a: "system",
          r: "COLLECTION_DEADLINE_PASSED",
        },
      ],
    );
    const audit = await one(
      `SELECT actor, outcome, metadata FROM donation.audit_event
        WHERE resource = $1 AND action = 'DONATION_EXPIRED'`,
      `donation:${published}`,
    );
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.["actor"], "system");
    assert.equal(audit[0]?.["outcome"], "SUCCESS");
    const events = await one(
      `SELECT event_type, payload FROM donation.outbox
        WHERE event_type = 'DonationExpired' AND payload->>'aggregateId' = $1`,
      published,
    );
    assert.equal(events.length, 1);
    assert.deepEqual((events[0]?.["payload"] as { payload: unknown }).payload, {
      donationId: published,
      aggregateVersion: 2,
    });
  });

  test("a second sweep expires nothing and emits no further event", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    assert.deepEqual((await sweep(org)).expiredIds, [id]);
    assert.deepEqual((await sweep(org)).expiredIds, []);
    assert.equal(
      (
        await one(
          `SELECT count(*)::int AS n FROM donation.outbox WHERE event_type = 'DonationExpired' AND payload->>'aggregateId' = $1`,
          id,
        )
      )[0]?.["n"],
      1,
    );
  });

  test("the batch size bounds one sweep and the next sweep continues", async () => {
    const org = h.newOrganization();
    const ids = [await seed(org), await seed(org), await seed(org)];
    const first = await sweep(org, 2);
    assert.equal(first.expiredIds.length, 2);
    const second = await sweep(org, 2);
    assert.equal(second.expiredIds.length, 1);
    assert.deepEqual(
      [...first.expiredIds, ...second.expiredIds].sort(),
      [...ids].sort(),
    );
  });

  test("FR-070: concurrent sweepers expire each donation once and emit one event each", async () => {
    const org = h.newOrganization();
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) ids.push(await seed(org));

    const results = await Promise.all([sweep(org), sweep(org), sweep(org)]);

    const all = results.flatMap((r) => [...r.expiredIds]);
    assert.equal(all.length, ids.length, "no donation expired twice or missed");
    assert.deepEqual([...all].sort(), [...ids].sort());
    for (const r of results) assert.deepEqual(r.failedIds, []);
    const rows = await one(
      `SELECT payload->>'aggregateId' AS id, count(*)::int AS n FROM donation.outbox
        WHERE event_type = 'DonationExpired' AND payload->>'aggregateId' = ANY($1::text[])
        GROUP BY 1`,
      ids,
    );
    assert.equal(rows.length, ids.length);
    for (const row of rows) assert.equal(row["n"], 1);
    const versions = await one(
      `SELECT DISTINCT aggregate_version AS v FROM donation.donation WHERE id = ANY($1::uuid[])`,
      ids,
    );
    assert.deepEqual(versions, [{ v: 2 }]);
  });
});
