// PL-004 task 14.3: gap cases for GET /api/v1/donations/:id/audit-events (complements audit-events-route.test.ts).
// Validates: FR-122, AC-005, AC-011.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { ADDRESS, startReadFixture, type ReadFixture } from "./read-fixture.ts";

let f: ReadFixture;

before(async () => {
  f = await startReadFixture(0x4000);
});

after(async () => {
  if (f !== undefined) await f.close();
});

async function seedAudit(
  donationId: string,
  action: string,
  at: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await f.h.mig.query(
    `INSERT INTO donation.audit_event (occurred_at, actor, action, resource, outcome, metadata)
     VALUES ($1::timestamptz, $2, $3, $4, 'SUCCESS', $5::jsonb)`,
    [
      at,
      f.users.adminA,
      action,
      `donation:${donationId}`,
      JSON.stringify(metadata),
    ],
  );
}

describe("audit visibility (FR-122, AC-005)", () => {
  test("only events of the requested donation are returned, and the page is clamped to the maximum", async () => {
    const mine = await f.seed(f.orgA);
    const other = await f.seed(f.orgA);
    for (let i = 0; i < 5; i++) {
      await seedAudit(
        mine,
        `MINE_${String(i)}`,
        `2030-01-01T00:00:0${String(i)}Z`,
      );
    }
    await seedAudit(other, "OTHER_DONATION", "2030-01-01T00:00:09Z");
    const page = await f.get(
      `/${mine}/audit-events?limit=100`,
      f.users.adminA,
      f.orgA,
    );
    assert.equal(page.status, 200);
    const items = page.body["items"] as { action: string }[];
    assert.equal(items.length, 3);
    assert.deepEqual(
      items.map((i) => i.action),
      ["MINE_0", "MINE_1", "MINE_2"],
    );
    assert.equal(page.raw.includes("OTHER_DONATION"), false);
  });

  test("an empty audit history returns no items and no cursor", async () => {
    const id = await f.seed(f.orgA);
    const page = await f.get(`/${id}/audit-events`, f.users.adminA, f.orgA);
    assert.equal(page.status, 200);
    assert.deepEqual(page.body["items"], []);
    assert.equal(page.body["nextCursor"], null);
  });

  test("DONOR_STAFF of the owner, a pending NGO and an anonymous caller are refused and nothing leaks", async () => {
    const id = await f.seed(f.orgA);
    await seedAudit(id, "DONATION_CREATED", "2030-01-01T00:00:01Z", {
      exactAddress: ADDRESS,
    });
    const staff = await f.get(`/${id}/audit-events`, f.users.staffA, f.orgA);
    assert.equal(staff.status, 404);
    assert.equal(staff.raw.includes("DONATION_CREATED"), false);
    const pending = await f.get(
      `/${id}/audit-events`,
      f.users.ngoPending,
      f.pendingNgoOrg,
    );
    assert.equal(pending.status, 404);
    assert.equal((await f.anonymous(`/${id}/audit-events`)).status, 401);
  });

  test("the owner's DONOR_ADMIN never receives the exact address stored in event metadata (AC-011)", async () => {
    const id = await f.seed(f.orgA);
    await seedAudit(id, "LOCATION_WRITTEN", "2030-01-01T00:00:01Z", {
      exactAddress: ADDRESS,
      pickupInstructions: "Ring the synthetic bell twice",
    });
    const page = await f.get(`/${id}/audit-events`, f.users.adminA, f.orgA);
    assert.equal(page.status, 200);
    assert.equal(page.raw.includes(ADDRESS), false);
    assert.equal(page.raw.includes("synthetic bell"), false);
  });
});
