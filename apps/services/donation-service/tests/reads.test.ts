// PL-004 task 14.3: gap cases for the list, read and public-view routes (complements read-routes.test.ts).
// Validates: FR-100, FR-101, FR-102, FR-103, AC-005, AC-011.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  ADDRESS,
  INSTRUCTIONS,
  startReadFixture,
  type ReadFixture,
} from "./read-fixture.ts";

let f: ReadFixture;

before(async () => {
  f = await startReadFixture(0x2000);
});

after(async () => {
  if (f !== undefined) await f.close();
});

describe("tenant isolation across every read route (AC-005, FR-103)", () => {
  test("another tenant gets 404 and exactly one DENIED audit per request on :id, history and audit-events", async () => {
    const id = await f.seed(f.orgA, "PUBLISHED");
    let expected = 0;
    for (const suffix of ["", "/history", "/audit-events"]) {
      const reply = await f.get(`/${id}${suffix}`, f.users.adminB, f.orgB);
      assert.equal(reply.status, 404, suffix);
      assert.equal(reply.raw.includes(ADDRESS), false);
      expected += 1;
      assert.equal(await f.deniedAudits(id), expected, suffix);
    }
  });

  test("an NGO member and an unrelated header organization get 404 on every owner-only read route", async () => {
    const id = await f.seed(f.orgA, "PUBLISHED");
    for (const suffix of ["", "/history", "/audit-events"]) {
      assert.equal(
        (await f.get(`/${id}${suffix}`, f.users.ngo, f.ngoOrg)).status,
        404,
        suffix,
      );
      // Member of B naming A in the header is not an ACTIVE member of A.
      assert.equal(
        (await f.get(`/${id}${suffix}`, f.users.adminB, f.orgA)).status,
        404,
        suffix,
      );
    }
  });

  test("an unauthenticated caller is refused on every read route", async () => {
    const id = await f.seed(f.orgA, "PUBLISHED");
    for (const path of [
      "",
      `/${id}`,
      `/${id}/public`,
      `/${id}/history`,
      `/${id}/audit-events`,
    ]) {
      const reply = await f.anonymous(path);
      assert.equal(reply.status, 401, path);
      assert.equal(reply.raw.includes(ADDRESS), false);
    }
  });
});

describe("DONOR_STAFF reads (FR-100, FR-101, FR-104)", () => {
  test("DONOR_STAFF of the owner lists, reads and reads history; staff of another tenant gets 404", async () => {
    const id = await f.seed(f.orgA, "PUBLISHED");
    const list = await f.get("?limit=3", f.users.staffA, f.orgA);
    assert.equal(list.status, 200);
    const items = list.body["items"] as { id: string }[];
    assert.ok(items.length > 0);
    assert.equal(list.raw.includes(ADDRESS), false);
    assert.equal(list.raw.includes(INSTRUCTIONS), false);
    assert.equal((await f.get(`/${id}`, f.users.staffA, f.orgA)).status, 200);
    assert.equal(
      (await f.get(`/${id}/history`, f.users.staffA, f.orgA)).status,
      200,
    );
    assert.equal((await f.get(`/${id}`, f.users.staffB, f.orgB)).status, 404);
    assert.equal(
      (await f.get(`/${id}/history`, f.users.staffB, f.orgB)).status,
      404,
    );
  });

  test("a list never contains another organization's donations", async () => {
    const mine = await f.seed(f.orgA);
    const theirs = await f.seed(f.orgB);
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string =
        cursor === null
          ? "?limit=3"
          : `?limit=3&cursor=${encodeURIComponent(cursor)}`;
      const page = await f.get(query, f.users.adminA, f.orgA);
      assert.equal(page.status, 200);
      ids.push(...(page.body["items"] as { id: string }[]).map((i) => i.id));
      cursor = page.body["nextCursor"] as string | null;
    } while (cursor !== null);
    assert.ok(ids.includes(mine));
    assert.equal(ids.includes(theirs), false);
  });
});

describe("public view is gated to PUBLISHED only (FR-102, AC-011)", () => {
  test("PUBLISHED is readable by a VERIFIED NGO; every other listing status and an unknown id give 404", async () => {
    const published = await f.seed(f.orgA, "PUBLISHED");
    const ok = await f.get(`/${published}/public`, f.users.ngo, f.ngoOrg);
    assert.equal(ok.status, 200);
    assert.equal(ok.raw.includes(ADDRESS), false);
    assert.equal(ok.raw.includes(INSTRUCTIONS), false);
    for (const listing of ["DRAFT", "PAUSED", "CANCELLED", "EXPIRED"]) {
      const id = await f.seed(f.orgA, listing);
      assert.equal(
        (await f.get(`/${id}/public`, f.users.ngo, f.ngoOrg)).status,
        404,
        listing,
      );
    }
    assert.equal(
      (await f.get(`/${randomUUID()}/public`, f.users.ngo, f.ngoOrg)).status,
      404,
    );
  });

  test("a PUBLISHED donation is hidden from a non-VERIFIED NGO, and an unpublished one stays hidden after publication elsewhere", async () => {
    const published = await f.seed(f.orgA, "PUBLISHED");
    assert.equal(
      (await f.get(`/${published}/public`, f.users.ngoPending, f.pendingNgoOrg))
        .status,
      404,
    );
    // Moving a donation away from PUBLISHED hides it again.
    await f.h.mig.query(
      `UPDATE donation.donation SET listing_status = 'PAUSED' WHERE id = $1::uuid`,
      [published],
    );
    assert.equal(
      (await f.get(`/${published}/public`, f.users.ngo, f.ngoOrg)).status,
      404,
    );
  });
});
