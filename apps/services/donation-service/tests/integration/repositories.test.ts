// PL-004 task 4.8: tenant-scoped repositories and the row lock against the real local Compose PostgreSQL,
// as the real donation_rt role through the generated Prisma client.
// Validates: AC-005 (tenant isolation), NFR-011 (row lock), SEC-004, NFR-006.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createTenantScope } from "../../src/modules/donation/domain/tenant-scope.ts";
import { createHarness, type Harness } from "./runtime.ts";

let h: Harness;
before(async () => {
  h = await createHarness();
});
after(async () => {
  await h?.cleanup();
});

const draft = { foodName: "it48-rice", updatedAt: new Date() };

describe("tenant-scoped repositories (AC-005, SEC-004)", () => {
  test("another organization's identifier returns nothing and changes nothing", async () => {
    const scopeA = createTenantScope({
      organizationId: h.newOrganization(),
      userId: "it-user-a",
    });
    const scopeB = createTenantScope({
      organizationId: h.newOrganization(),
      userId: "it-user-b",
    });

    const created = await h.uow.run(async ({ repositories }) => {
      const donation = await repositories.donations.createDraft(scopeA, draft);
      await repositories.locations.upsertPrivate(scopeA, donation.id, {
        exactAddress: "it48 synthetic address",
        exactLat: 23.02,
        exactLng: 72.57,
      });
      return donation;
    });

    const seenByB = await h.uow.run(async ({ repositories: r }) => ({
      byId: await r.donations.findById(scopeB, created.id),
      list: await r.donations.list(scopeB, { limit: 50 }),
      update: await r.donations.update(scopeB, created.id, 1, {
        foodName: "hijacked",
      }),
      findPrivate: await r.locations.findPrivate(scopeB, created.id),
      writePrivate: await r.locations.upsertPrivate(scopeB, created.id, {
        exactAddress: "it48 overwrite",
        exactLat: 0,
        exactLng: 0,
      }),
    }));
    assert.equal(seenByB.byId, null);
    assert.deepEqual(seenByB.list, []);
    assert.equal(seenByB.update, null);
    assert.equal(seenByB.findPrivate, null);
    assert.equal(seenByB.writePrivate, null);

    // The owner still sees the untouched row.
    const seenByA = await h.uow.run(async ({ repositories: r }) => ({
      donation: await r.donations.findById(scopeA, created.id),
      location: await r.locations.findPrivate(scopeA, created.id),
    }));
    assert.equal(seenByA.donation?.foodName, "it48-rice");
    assert.equal(seenByA.donation?.aggregateVersion, 1);
    assert.equal(seenByA.location?.exactAddress, "it48 synthetic address");
  });
});

describe("row lock (NFR-011)", () => {
  test("FOR UPDATE serializes two concurrent writers", async () => {
    const scope = createTenantScope({
      organizationId: h.newOrganization(),
      userId: "it-user-lock",
    });
    const { id } = await h.uow.run(({ repositories }) =>
      repositories.donations.createDraft(scope, draft),
    );

    const observed: { version: number; start: number; end: number }[] = [];
    const writer = (label: string): Promise<void> =>
      h.uow.run(async ({ lockDonation, repositories }) => {
        const locked = await lockDonation(id);
        assert.ok(locked, "row is locked and visible");
        const start = Date.now();
        await new Promise((resolve) => setTimeout(resolve, 400)); // hold the lock
        const updated = await repositories.donations.update(
          scope,
          id,
          locked.aggregateVersion,
          {
            description: label,
          },
        );
        assert.ok(
          updated,
          "no lost update: the version read under the lock is current",
        );
        observed.push({
          version: locked.aggregateVersion,
          start,
          end: Date.now(),
        });
      });

    await Promise.all([writer("first"), writer("second")]);

    assert.equal(observed.length, 2);
    const [early, late] = [...observed].sort((x, y) => x.start - y.start);
    assert.ok(early && late);
    assert.equal(early.version, 1);
    assert.equal(
      late.version,
      2,
      "the second writer waited and saw the committed version",
    );
    assert.ok(late.start >= early.end - 5, "critical sections do not overlap");

    const final = await h.mig.query(
      `SELECT aggregate_version FROM donation.donation WHERE id = $1`,
      [id],
    );
    assert.equal(final.rows[0]?.["aggregate_version"], 3);
  });
});
