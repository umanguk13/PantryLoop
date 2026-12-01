// PL-004 task 7.3: Original_Quantity capture and Quantity_History on the local Compose PostgreSQL, real
// UnitOfWork and repositories. Validates: AC-009, FR-024, FR-025.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  appendQuantityChangedIfAny,
  recordOriginalQuantity,
} from "../../src/modules/donation/application/quantity-history.ts";
import { createTenantScope } from "../../src/modules/donation/domain/tenant-scope.ts";
import { createHarness, type Harness } from "./runtime.ts";

const USER = "00000000-0000-4000-8000-0000000000e3";
let h: Harness;

before(async () => {
  h = await createHarness();
});
after(async () => {
  if (h !== undefined) await h.cleanup();
});

async function seed(org: string): Promise<string> {
  const id = randomUUID();
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, collection_deadline_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, 'DRAFT', 'AVAILABLE', 1, 'Dal', 'COOKED', 10, 'kg', '2030-03-01T00:00:00Z', $3, now())`,
    [id, org, USER],
  );
  return id;
}

const history = async (id: string) =>
  (
    await h.mig.query(
      `SELECT kind, previous_quantity::float AS p, previous_unit_code AS pu, new_quantity::float AS n,
              new_unit_code AS nu, actor_user_id, donation_version
         FROM donation.donation_quantity_history WHERE donation_id = $1::uuid ORDER BY occurred_at, donation_version`,
      [id],
    )
  ).rows as Record<string, unknown>[];

const original = async (id: string) =>
  (
    await h.mig.query(
      `SELECT original_quantity::float AS q, original_unit_code AS u FROM donation.donation WHERE id = $1::uuid`,
      [id],
    )
  ).rows[0] as Record<string, unknown>;

/** The publish-shaped transaction task 9.1 will run: lock, record the original, update with a version bump. */
function publishLike(
  org: string,
  id: string,
  options: { failAfter?: boolean } = {},
) {
  const scope = createTenantScope({ organizationId: org, userId: USER });
  return h.uow.run(async ({ repositories, lockDonation }) => {
    await lockDonation(id);
    const row = await repositories.donations.findById(scope, id);
    assert.ok(row !== null);
    const patch = await recordOriginalQuantity(
      repositories.history,
      scope,
      row,
      row.aggregateVersion + 1,
    );
    await repositories.donations.update(scope, id, row.aggregateVersion, {
      listingStatus: "PUBLISHED",
      ...patch,
    });
    if (options.failAfter === true) throw new Error("boom");
    return patch;
  });
}

function edit(org: string, id: string, quantity: string, unit: string) {
  const scope = createTenantScope({ organizationId: org, userId: USER });
  return h.uow.run(async ({ repositories, lockDonation }) => {
    await lockDonation(id);
    const row = await repositories.donations.findById(scope, id);
    assert.ok(row !== null);
    const version = row.aggregateVersion + 1;
    await repositories.donations.update(scope, id, row.aggregateVersion, {
      currentQuantity: quantity,
      currentUnitCode: unit,
    });
    const appended = await appendQuantityChangedIfAny(
      repositories.history,
      scope,
      row,
      { quantity: Number(quantity), unitCode: unit },
      version,
    );
    return appended;
  });
}

describe("Original_Quantity and Quantity_History", () => {
  test("FR-024: first publish writes ORIGINAL_DECLARED with actor and version and sets the original columns", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    const patch = await publishLike(org, id);
    assert.deepEqual(patch, { originalQuantity: "10", originalUnitCode: "kg" });
    assert.deepEqual(await original(id), { q: 10, u: "kg" });
    assert.deepEqual(await history(id), [
      {
        kind: "ORIGINAL_DECLARED",
        p: null,
        pu: null,
        n: 10,
        nu: "kg",
        actor_user_id: USER,
        donation_version: 2,
      },
    ]);
  });

  test("AC-009: later edits append CHANGED rows and never touch the original; a republish adds no second original", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    await publishLike(org, id);
    assert.equal(await edit(org, id, "7", "kg"), true);
    assert.equal(await edit(org, id, "7", "kg"), false); // no-op change: no row
    assert.equal(await edit(org, id, "5", "pcs"), true);
    // Republish (for example after pause and resume): original is kept, nothing appended.
    assert.equal(await publishLike(org, id), null);

    assert.deepEqual(await original(id), { q: 10, u: "kg" });
    const rows = await history(id);
    assert.deepEqual(
      rows.map((r) => [r["kind"], r["p"], r["pu"], r["n"], r["nu"]]),
      [
        ["ORIGINAL_DECLARED", null, null, 10, "kg"],
        ["CHANGED", 10, "kg", 7, "kg"],
        ["CHANGED", 7, "kg", 5, "pcs"],
      ],
    );
    assert.deepEqual(
      rows.map((r) => [r["actor_user_id"], r["donation_version"]]),
      [
        [USER, 2],
        [USER, 3],
        // The test helper bumps the version on the no-op call too (version 4). The real edit does not.
        [USER, 5],
      ],
    );
  });

  test("rollback leaves no history row and no original", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    await assert.rejects(publishLike(org, id, { failAfter: true }), /boom/);
    assert.deepEqual(await history(id), []);
    assert.deepEqual(await original(id), { q: null, u: null });
  });

  test("another organization cannot record an original for the donation", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    await assert.rejects(publishLike(h.newOrganization(), id));
    assert.deepEqual(await history(id), []);
  });
});
