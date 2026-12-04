// PL-004 task 14.3: gap cases for GET /api/v1/donations/:id/history (complements read-routes.test.ts).
// Validates: FR-104, AC-005, AC-034.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { startReadFixture, type ReadFixture } from "./read-fixture.ts";

let f: ReadFixture;

before(async () => {
  f = await startReadFixture(0x3000);
});

after(async () => {
  if (f !== undefined) await f.close();
});

async function statusRow(id: string, at: string): Promise<void> {
  await f.h.mig.query(
    `INSERT INTO donation.donation_status_history
       (donation_id, from_listing_status, to_listing_status, actor_user_id, occurred_at)
     VALUES ($1::uuid, 'DRAFT', 'PUBLISHED', $2, $3::timestamptz)`,
    [id, f.users.adminA, at],
  );
}

async function collect(
  id: string,
  user: string,
  org: string | undefined,
  limit: number,
): Promise<{ kind: string; id?: string }[]> {
  const rows: { kind: string; id?: string }[] = [];
  let cursor: string | null = null;
  do {
    const query: string =
      cursor === null
        ? `?limit=${String(limit)}`
        : `?limit=${String(limit)}&cursor=${encodeURIComponent(cursor)}`;
    const page = await f.get(`/${id}/history${query}`, user, org);
    assert.equal(page.status, 200);
    assert.ok(
      (page.body["items"] as unknown[]).length <= limit,
      "page exceeds limit",
    );
    rows.push(...(page.body["items"] as { kind: string; id?: string }[]));
    cursor = page.body["nextCursor"] as string | null;
  } while (cursor !== null);
  return rows;
}

describe("history ordering and pagination (FR-104, AC-034)", () => {
  test("an empty history returns no items and no cursor", async () => {
    const id = await f.seed(f.orgA);
    const reply = await f.get(`/${id}/history`, f.users.adminA, f.orgA);
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body["items"], []);
    assert.equal(reply.body["nextCursor"], null);
  });

  test("rows sharing one instant keep one stable order, and page size does not change it", async () => {
    const id = await f.seed(f.orgA, "PUBLISHED");
    for (let i = 0; i < 4; i++) await statusRow(id, "2030-01-01T00:00:05Z");
    await statusRow(id, "2030-01-01T00:00:01Z");
    const one = await collect(id, f.users.adminA, f.orgA, 1);
    const three = await collect(id, f.users.adminA, f.orgA, 3);
    const again = await collect(id, f.users.staffA, f.orgA, 2);
    assert.equal(one.length, 5);
    assert.deepEqual(three, one);
    assert.deepEqual(again, one);
    assert.equal(
      new Set(one.map((r) => JSON.stringify(r))).size,
      5,
      "no row repeated or dropped",
    );
  });

  test("the limit is clamped to the maximum and invalid limits or keys give 400", async () => {
    const id = await f.seed(f.orgA, "PUBLISHED");
    for (let i = 0; i < 5; i++)
      await statusRow(id, `2030-01-01T00:00:0${String(i)}Z`);
    const clamped = await f.get(
      `/${id}/history?limit=100`,
      f.users.adminA,
      f.orgA,
    );
    assert.equal(clamped.status, 200);
    assert.equal((clamped.body["items"] as unknown[]).length, 3);
    for (const query of ["?limit=0", "?limit=abc", "?orgId=x"]) {
      assert.equal(
        (await f.get(`/${id}/history${query}`, f.users.adminA, f.orgA)).status,
        400,
        query,
      );
    }
  });
});

describe("history access (FR-104, AC-005, AC-034)", () => {
  test("Platform_Admin gets 404 for an unknown or malformed id and reads an existing one", async () => {
    const id = await f.seed(f.orgA, "PUBLISHED");
    assert.equal((await f.get(`/${id}/history`, f.users.admin)).status, 200);
    assert.equal(
      (await f.get(`/${randomUUID()}/history`, f.users.admin)).status,
      404,
    );
    assert.equal(
      (await f.get("/not-a-uuid/history", f.users.admin)).status,
      404,
    );
  });

  test("an NGO member, a pending NGO and another tenant's staff get 404 and no history row leaks", async () => {
    const id = await f.seed(f.orgA, "PUBLISHED");
    await statusRow(id, "2030-01-01T00:00:01Z");
    for (const [user, org] of [
      [f.users.ngo, f.ngoOrg],
      [f.users.ngoPending, f.pendingNgoOrg],
      [f.users.staffB, f.orgB],
    ] as const) {
      const reply = await f.get(`/${id}/history`, user, org);
      assert.equal(reply.status, 404);
      assert.equal(reply.raw.includes("PUBLISHED"), false);
    }
  });
});
