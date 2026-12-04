// PL-004 task 3.4: database constraints against the real local Compose PostgreSQL container.
// FR-085: at most one active Hold of each kind per Donation, enforced by a partial unique index.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { connectAs, insertDonationSql, type PgClient } from "./db.ts";

const UNIQUE_VIOLATION = "23505";
const donationId = randomUUID();
let a: PgClient;
let b: PgClient;
let mig: PgClient;

const insertHold = (kind: string): string =>
  `INSERT INTO donation.donation_hold (donation_id, kind) VALUES ('${donationId}', '${kind}')`;

before(async () => {
  [a, b, mig] = await Promise.all([
    connectAs("donation_rt"),
    connectAs("donation_rt"),
    connectAs("donation_mig"),
  ]);
  await a.query(insertDonationSql(donationId)); // committed, removed in after()
});

after(async () => {
  // Hold rows are mutable but the donation row is referenced (ON DELETE RESTRICT), so clean up as owner.
  if (mig) {
    await mig.query(
      `DELETE FROM donation.donation_hold WHERE donation_id = '${donationId}'`,
    );
    await mig.query(`DELETE FROM donation.donation WHERE id = '${donationId}'`);
  }
  await Promise.allSettled([a?.end(), b?.end(), mig?.end()]);
});

describe("active Hold uniqueness", () => {
  test("two concurrent inserts of the same active kind: exactly one succeeds", async () => {
    // Two connections fire an autocommit insert at the same moment.
    const results = await Promise.allSettled([
      a.query(insertHold("FOOD_SAFETY_CONCERN")),
      b.query(insertHold("FOOD_SAFETY_CONCERN")),
    ]);

    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    assert.equal(ok.length, 1, "exactly one insert succeeds");
    assert.equal(failed.length, 1);
    assert.equal(
      (failed[0]?.reason as { code?: string }).code,
      UNIQUE_VIOLATION,
    );

    const count = await mig.query(
      `SELECT count(*)::int AS n FROM donation.donation_hold
       WHERE donation_id = '${donationId}' AND kind = 'FOOD_SAFETY_CONCERN' AND released_at IS NULL`,
    );
    assert.equal(count.rows[0]?.["n"], 1);
  });

  test("a different kind is still allowed, and the same kind after release is allowed", async () => {
    await a.query(insertHold("ADMIN_MODERATION"));
    await a.query(
      `UPDATE donation.donation_hold SET released_at = now() WHERE donation_id = '${donationId}' AND kind = 'FOOD_SAFETY_CONCERN'`,
    );
    await a.query(insertHold("FOOD_SAFETY_CONCERN"));
    const count = await mig.query(
      `SELECT count(*)::int AS n FROM donation.donation_hold WHERE donation_id = '${donationId}' AND released_at IS NULL`,
    );
    assert.equal(count.rows[0]?.["n"], 2);
  });
});
