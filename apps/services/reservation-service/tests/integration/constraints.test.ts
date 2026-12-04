import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  CHECK_VIOLATION,
  MIG_URL,
  RT_URL,
  SKIP_REASON,
  UNIQUE_VIOLATION,
  connect,
  sqlState,
  type DbClient,
} from "./db.ts";

// PL-007 task 3.4. Covers FR-002, FR-003 (AC-002) and the testing.md concurrency pattern: two simultaneous
// reservations for one donation, only one succeeds. Uses real concurrent connections as reservation_rt.
// Every row is keyed to a random donation ID and removed in `after` (reservation_rt may DELETE reservation).

const INSERT = `INSERT INTO reservation.reservation
  (donation_id, donor_organization_id, ngo_organization_id, fulfillment_mode, status,
   collection_deadline, donation_aggregate_version, created_by, updated_at)
  VALUES ($1, $2, $3, $4, $5, now() + interval '1 day', 1, 'test-user', now())`;

function insert(
  client: DbClient,
  donationId: string,
  status: string,
  mode = "NGO_SELF_PICKUP",
) {
  return client.query(INSERT, [
    donationId,
    randomUUID(),
    randomUUID(),
    mode,
    status,
  ]);
}

describe("reservation constraints", { skip: SKIP_REASON }, () => {
  let a: DbClient;
  let b: DbClient;
  let admin: DbClient;
  const donations: string[] = [];
  const fresh = (): string => {
    const id = randomUUID();
    donations.push(id);
    return id;
  };

  before(async () => {
    a = await connect(RT_URL as string);
    b = await connect(RT_URL as string);
    admin = await connect(MIG_URL as string);
  });
  after(async () => {
    if (a && donations.length > 0) {
      await a.query(
        "DELETE FROM reservation.reservation WHERE donation_id = ANY($1::uuid[])",
        [donations],
      );
    }
    await a?.end();
    await b?.end();
    await admin?.end();
  });

  describe("one active reservation per donation (FR-002, FR-003)", () => {
    for (const [first, second] of [
      ["RESERVED", "RESERVED"],
      ["ACCEPTED", "ACCEPTED"],
      ["RESERVED", "ACCEPTED"],
      ["ACCEPTED", "RESERVED"],
    ] as const) {
      test(`two concurrent inserts (${first} and ${second}): exactly one succeeds`, async () => {
        const donationId = fresh();
        const results = await Promise.allSettled([
          insert(a, donationId, first),
          insert(b, donationId, second),
        ]);
        const ok = results.filter((r) => r.status === "fulfilled");
        const failed = results.filter((r) => r.status === "rejected");
        assert.equal(ok.length, 1);
        assert.equal(failed.length, 1);
        assert.equal(
          (failed[0] as PromiseRejectedResult).reason?.code,
          UNIQUE_VIOLATION,
        );
        const count = await a.query(
          "SELECT count(*)::int AS n FROM reservation.reservation WHERE donation_id = $1",
          [donationId],
        );
        assert.equal(count.rows[0]?.["n"], 1);
      });
    }

    test("a sequential second active insert fails with unique_violation", async () => {
      const donationId = fresh();
      await insert(a, donationId, "RESERVED");
      assert.equal(
        await sqlState(b, INSERT, [
          donationId,
          randomUUID(),
          randomUUID(),
          "NGO_SELF_PICKUP",
          "ACCEPTED",
        ]),
        UNIQUE_VIOLATION,
      );
    });

    test("inactive reservations do not block a new active one and may repeat", async () => {
      const donationId = fresh();
      for (const status of ["REJECTED", "EXPIRED", "CANCELLED", "NO_SHOW"]) {
        await insert(a, donationId, status);
      }
      await insert(a, donationId, "RESERVED");
      const count = await a.query(
        "SELECT count(*)::int AS n FROM reservation.reservation WHERE donation_id = $1",
        [donationId],
      );
      assert.equal(count.rows[0]?.["n"], 5);
    });

    test("an active reservation for a different donation is independent", async () => {
      await insert(a, fresh(), "RESERVED");
      await insert(b, fresh(), "RESERVED");
    });

    test("releasing the active reservation lets a new one be inserted", async () => {
      const donationId = fresh();
      await insert(a, donationId, "RESERVED");
      await a.query(
        "UPDATE reservation.reservation SET status = 'CANCELLED', updated_at = now() WHERE donation_id = $1",
        [donationId],
      );
      await insert(b, donationId, "RESERVED");
    });
  });

  describe("check constraints reject invalid enumerations", () => {
    test("reservation.status", async () => {
      assert.equal(
        await sqlState(a, INSERT, [
          fresh(),
          randomUUID(),
          randomUUID(),
          "NGO_SELF_PICKUP",
          "COMPLETED",
        ]),
        CHECK_VIOLATION,
      );
    });
    test("reservation.fulfillment_mode", async () => {
      assert.equal(
        await sqlState(a, INSERT, [
          fresh(),
          randomUUID(),
          randomUUID(),
          "DRONE",
          "RESERVED",
        ]),
        CHECK_VIOLATION,
      );
    });
    test("status_history.to_status and from_status", async () => {
      const donationId = fresh();
      await insert(a, donationId, "RESERVED");
      const r = await a.query(
        "SELECT id FROM reservation.reservation WHERE donation_id = $1",
        [donationId],
      );
      const reservationId = r.rows[0]?.["id"];
      const sql =
        "INSERT INTO reservation.status_history (reservation_id, from_status, to_status, actor) VALUES ($1, $2, $3, 'test')";
      assert.equal(
        await sqlState(a, sql, [reservationId, null, "BOGUS"]),
        CHECK_VIOLATION,
      );
      assert.equal(
        await sqlState(a, sql, [reservationId, "BOGUS", "ACCEPTED"]),
        CHECK_VIOLATION,
      );
    });
    test("no_show_record.appeal_status", async () => {
      const donationId = fresh();
      await insert(a, donationId, "NO_SHOW");
      const r = await a.query(
        "SELECT id FROM reservation.reservation WHERE donation_id = $1",
        [donationId],
      );
      assert.equal(
        await sqlState(
          a,
          "INSERT INTO reservation.no_show_record (reservation_id, reported_by, reason, appeal_status) VALUES ($1, 'test', 'x', 'BOGUS')",
          [r.rows[0]?.["id"]],
        ),
        CHECK_VIOLATION,
      );
    });
  });
});
