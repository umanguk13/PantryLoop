// PL-004 task 9.3: expiration semantics beyond the sweeper's own suite. Real local Compose PostgreSQL.
// Two concurrent sweepers expiring once is already covered by tests/integration/expiration-sweep.test.ts
// ("FR-070: concurrent sweepers expire each donation once"), so it is referenced, not duplicated.
// Validates: FR-067 to FR-071, AC-018; testing.md Lifecycle tests.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { cancelDonation } from "../src/modules/donation/application/cancel-donation.ts";
import { runExpirationSweep } from "../src/modules/donation/application/run-expiration-sweep.ts";
import { evaluateReservable } from "../src/modules/donation/domain/hold.ts";
import type { HoldKind } from "../src/modules/donation/domain/hold.ts";
import { createTenantScope } from "../src/modules/donation/domain/tenant-scope.ts";
import { createHarness, type Harness } from "./integration/runtime.ts";

const USER = "00000000-0000-4000-8000-0000000000d1";
const DEADLINE = new Date("2030-03-01T12:00:00.000Z");
const BEFORE = new Date("2030-03-01T11:59:59.999Z");
const AFTER = new Date("2030-03-01T12:00:00.001Z");

type Listing = "DRAFT" | "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED";
type Availability = "AVAILABLE" | "RESERVED" | "COMPLETED";

let h: Harness;
const donationIds: string[] = [];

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
  } finally {
    await h.cleanup();
  }
});

async function seed(
  org: string,
  listing: Listing,
  availability: Availability = "AVAILABLE",
  deadline: Date = DEADLINE,
  withHold = false,
): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, published_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, 1, 'Dal', 'COOKED', 10, 'kg', 10, 'kg', $5, $6, $7, now())`,
    [
      id,
      org,
      listing,
      availability,
      deadline.toISOString(),
      listing === "DRAFT" ? null : "2029-12-31T00:00:00Z",
      USER,
    ],
  );
  if (withHold) {
    await h.mig.query(
      `INSERT INTO donation.donation_hold (donation_id, kind) VALUES ($1::uuid, 'ADMIN_MODERATION')`,
      [id],
    );
  }
  return id;
}

const rows = async (sql: string, params: unknown[]) =>
  (await h.mig.query(sql, params)).rows as Record<string, unknown>[];
const listingOf = async (id: string): Promise<unknown> =>
  (
    await rows(
      `SELECT listing_status FROM donation.donation WHERE id = $1::uuid`,
      [id],
    )
  )[0]?.["listing_status"];
const eventCount = async (id: string, type: string): Promise<number> =>
  Number(
    (
      await rows(
        `SELECT count(*) AS n FROM donation.outbox WHERE event_type = $2 AND payload->>'aggregateId' = $1`,
        [id, type],
      )
    )[0]?.["n"],
  );

/** Reads the Donation as the service does (own-tenant repository read) and evaluates Reservable at `now`. */
async function reservableAt(org: string, id: string, now: Date) {
  const scope = createTenantScope({ organizationId: org, userId: USER });
  return h.uow.run(async ({ repositories }) => {
    const row = await repositories.donations.findById(scope, id);
    assert.notEqual(row, null);
    if (row === null) throw new Error("unreachable");
    const holds = await repositories.holds.listActive(scope, id);
    return evaluateReservable({
      listingStatus: row.listingStatus,
      availabilityStatus: row.availabilityStatus,
      activeHolds: holds.map((hold) => hold.kind as HoldKind),
      collectionDeadline: row.collectionDeadlineAt as Date,
      now,
      currentQuantity: Number(row.currentQuantity),
    });
  });
}

describe("deadline passed is non-reservable immediately, before the sweeper runs (FR-069, AC-018)", () => {
  test("a PUBLISHED AVAILABLE donation is reservable until the deadline and not from the deadline on", async () => {
    const org = h.newOrganization();
    const id = await seed(org, "PUBLISHED");

    assert.deepEqual(await reservableAt(org, id, BEFORE), {
      reservable: true,
      reasons: [],
    });
    for (const now of [DEADLINE, AFTER]) {
      const result = await reservableAt(org, id, now);
      assert.equal(result.reservable, false);
      assert.deepEqual(result.reasons, ["DEADLINE_PASSED"]);
    }
    // The sweeper has not run: the stored status is still PUBLISHED and no event exists.
    assert.equal(await listingOf(id), "PUBLISHED");
    assert.equal(await eventCount(id, "DonationExpired"), 0);
  });

  test("a PAUSED donation past its deadline reports both reasons until swept", async () => {
    const org = h.newOrganization();
    const id = await seed(org, "PAUSED");
    assert.deepEqual((await reservableAt(org, id, AFTER)).reasons, [
      "LISTING_NOT_PUBLISHED",
      "DEADLINE_PASSED",
    ]);
  });

  test("after the sweep the donation stays non-reservable for the listing status, not the deadline alone", async () => {
    const org = h.newOrganization();
    const id = await seed(org, "PUBLISHED");
    await runExpirationSweep({
      uow: h.uow,
      now: () => AFTER,
      donorOrganizationId: org,
    });
    assert.equal(await listingOf(id), "EXPIRED");
    const result = await reservableAt(org, id, BEFORE);
    assert.equal(result.reservable, false);
    assert.deepEqual(result.reasons, ["LISTING_NOT_PUBLISHED"]);
  });

  test("a sweep at an instant before the deadline expires nothing", async () => {
    const org = h.newOrganization();
    const id = await seed(org, "PUBLISHED");
    const result = await runExpirationSweep({
      uow: h.uow,
      now: () => BEFORE,
      donorOrganizationId: org,
    });
    assert.deepEqual(result.expiredIds, []);
    assert.equal(await listingOf(id), "PUBLISHED");
  });
});

describe("sweeper over every listing x availability pair (FR-067, FR-068)", () => {
  const LISTINGS: Listing[] = [
    "DRAFT",
    "PUBLISHED",
    "PAUSED",
    "CANCELLED",
    "EXPIRED",
  ];
  const AVAILABILITY: Availability[] = ["AVAILABLE", "RESERVED", "COMPLETED"];

  test("only PUBLISHED or PAUSED with AVAILABLE past the deadline expire; every other pair is untouched with no event", async () => {
    const org = h.newOrganization();
    const seeded = new Map<string, [Listing, Availability]>();
    for (const listing of LISTINGS) {
      for (const availability of AVAILABILITY) {
        seeded.set(await seed(org, listing, availability), [
          listing,
          availability,
        ]);
      }
    }
    const result = await runExpirationSweep({
      uow: h.uow,
      now: () => AFTER,
      donorOrganizationId: org,
    });
    for (const [id, [listing, availability]] of seeded) {
      const expires =
        (listing === "PUBLISHED" || listing === "PAUSED") &&
        availability === "AVAILABLE";
      assert.equal(
        result.expiredIds.includes(id),
        expires,
        `${listing}/${availability}`,
      );
      assert.equal(await listingOf(id), expires ? "EXPIRED" : listing);
      assert.equal(
        await eventCount(id, "DonationExpired"),
        expires ? 1 : 0,
        `${listing}/${availability}`,
      );
    }
    assert.deepEqual(result.failedIds, []);
  });

  test("an expired donation is terminal: cancel is refused and emits nothing", async () => {
    const org = h.newOrganization();
    const id = await seed(org, "PUBLISHED");
    await runExpirationSweep({
      uow: h.uow,
      now: () => AFTER,
      donorOrganizationId: org,
    });
    await assert.rejects(
      cancelDonation(
        { uow: h.uow, now: () => AFTER },
        {
          actor: {
            scope: createTenantScope({ organizationId: org, userId: USER }),
            role: "DONOR_ADMIN",
            organizationStatus: "VERIFIED",
          },
          donationId: id,
          input: { expectedVersion: 2, reasonCode: "DONOR_REQUEST" },
        },
      ),
      (error: unknown) =>
        (error as { code?: string }).code === "INVALID_STATE_TRANSITION",
    );
    assert.equal(await listingOf(id), "EXPIRED");
    assert.equal(await eventCount(id, "DonationCancelled"), 0);
  });
});

describe("sweeper racing a donor cancel (FR-070)", () => {
  test("exactly one terminal outcome and exactly one matching event", async () => {
    for (let round = 0; round < 5; round += 1) {
      const org = h.newOrganization();
      const id = await seed(org, "PUBLISHED");
      const [sweep, cancel] = await Promise.allSettled([
        runExpirationSweep({
          uow: h.uow,
          now: () => AFTER,
          donorOrganizationId: org,
        }),
        cancelDonation(
          { uow: h.uow, now: () => AFTER },
          {
            actor: {
              scope: createTenantScope({ organizationId: org, userId: USER }),
              role: "DONOR_ADMIN",
              organizationStatus: "VERIFIED",
            },
            donationId: id,
            input: { expectedVersion: 1, reasonCode: "DONOR_REQUEST" },
          },
        ),
      ]);
      assert.equal(sweep.status, "fulfilled");
      const status = await listingOf(id);
      assert.ok(status === "EXPIRED" || status === "CANCELLED", String(status));
      const expired = await eventCount(id, "DonationExpired");
      const cancelled = await eventCount(id, "DonationCancelled");
      assert.equal(expired + cancelled, 1, `round ${String(round)}`);
      assert.equal(expired, status === "EXPIRED" ? 1 : 0);
      assert.equal(
        cancel.status === "fulfilled",
        status === "CANCELLED",
        `round ${String(round)}`,
      );
    }
  });
});

describe("holds do not block expiry bookkeeping questions (A-17)", () => {
  test("a held PUBLISHED donation past its deadline is not reservable for both reasons and still expires", async () => {
    const org = h.newOrganization();
    const id = await seed(org, "PUBLISHED", "AVAILABLE", DEADLINE, true);
    assert.deepEqual((await reservableAt(org, id, AFTER)).reasons, [
      "ACTIVE_HOLD",
      "DEADLINE_PASSED",
    ]);
    const result = await runExpirationSweep({
      uow: h.uow,
      now: () => AFTER,
      donorOrganizationId: org,
    });
    assert.deepEqual(result.expiredIds, [id]);
  });
});
