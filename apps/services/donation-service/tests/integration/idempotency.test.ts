// PL-004 task 4.8: idempotency store against the real local Compose PostgreSQL.
// Validates: AC-005 (no duplicate rows on replay), NFR-006, EVT-001.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createTenantScope } from "../../src/modules/donation/domain/tenant-scope.ts";
import { IdempotencyStore } from "../../src/modules/donation/infrastructure/idempotency/idempotency-store.ts";
import {
  TEST_RESOURCE_PREFIX,
  createHarness,
  type Harness,
} from "./runtime.ts";

let h: Harness;
before(async () => {
  h = await createHarness();
});
after(async () => {
  await h?.cleanup();
});

/** One create-donation request: idempotency check, draft row, audit row (and its event), stored response. */
function createRequest(organizationId: string, key: string, payload: unknown) {
  const scope = createTenantScope({ organizationId, userId: "it-user" });
  const identity = {
    donorOrganizationId: organizationId,
    userId: "it-user",
    key,
  };
  return h.uow.run(async ({ tx, repositories, audit }) =>
    new IdempotencyStore(tx).execute(identity, payload, async () => {
      const donation = await repositories.donations.createDraft(scope, {
        foodName: "it48-dal",
        updatedAt: new Date(),
      });
      await audit.record({
        actor: "it-user",
        action: "DONATION_CREATED",
        resource: `${TEST_RESOURCE_PREFIX}${organizationId}`,
        outcome: "SUCCESS",
        metadata: {
          donationId: donation.id,
          donorOrganizationId: organizationId,
        },
      });
      return { status: 201, body: { id: donation.id } };
    }),
  );
}

async function rowCounts(
  organizationId: string,
): Promise<{ donations: number; audits: number; records: number }> {
  const n = async (sql: string): Promise<number> =>
    Number((await h.mig.query(sql, [organizationId])).rows[0]?.["n"]);
  return {
    donations: await n(
      `SELECT count(*)::int AS n FROM donation.donation WHERE donor_organization_id = $1`,
    ),
    audits: await n(
      `SELECT count(*)::int AS n FROM donation.audit_event WHERE resource = '${TEST_RESOURCE_PREFIX}' || $1::text`,
    ),
    records: await n(
      `SELECT count(*)::int AS n FROM donation.donation_idempotency_record WHERE donor_organization_id = $1`,
    ),
  };
}

describe("idempotency store", () => {
  test("a replayed key returns the stored response and creates no second row", async () => {
    const org = h.newOrganization();
    const first = await createRequest(org, "key-replay", {
      foodName: "dal",
      qty: 3,
    });
    // Same payload with keys in another order is the same request.
    const second = await createRequest(org, "key-replay", {
      qty: 3,
      foodName: "dal",
    });

    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);
    assert.deepEqual(second.response, first.response);
    assert.deepEqual(await rowCounts(org), {
      donations: 1,
      audits: 1,
      records: 1,
    });
  });

  test("the same key with a different payload is rejected and writes nothing", async () => {
    const org = h.newOrganization();
    await createRequest(org, "key-reuse", { foodName: "dal" });
    await assert.rejects(
      createRequest(org, "key-reuse", { foodName: "rice" }),
      (error: unknown) =>
        (error as { code?: string }).code === "IDEMPOTENCY_KEY_REUSED",
    );
    assert.deepEqual(await rowCounts(org), {
      donations: 1,
      audits: 1,
      records: 1,
    });
  });

  test("the same key in another organization is an independent request", async () => {
    const orgA = h.newOrganization();
    const orgB = h.newOrganization();
    const a = await createRequest(orgA, "shared-key", { foodName: "dal" });
    const b = await createRequest(orgB, "shared-key", { foodName: "dal" });
    assert.equal(a.replayed, false);
    assert.equal(b.replayed, false);
    assert.notDeepEqual(a.response.body, b.response.body);
  });

  test("two concurrent same-key requests yield exactly one row", async () => {
    const org = h.newOrganization();
    const results = await Promise.all([
      createRequest(org, "key-race", { foodName: "dal" }),
      createRequest(org, "key-race", { foodName: "dal" }),
    ]);
    assert.deepEqual(results.map((r) => r.replayed).sort(), [false, true]);
    assert.deepEqual(results[0]?.response, results[1]?.response);
    assert.deepEqual(await rowCounts(org), {
      donations: 1,
      audits: 1,
      records: 1,
    });
  });

  test("five concurrent same-key requests yield exactly one row", async () => {
    const org = h.newOrganization();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        createRequest(org, "key-race-5", { foodName: "dal" }),
      ),
    );
    assert.equal(results.filter((r) => !r.replayed).length, 1);
    assert.deepEqual(await rowCounts(org), {
      donations: 1,
      audits: 1,
      records: 1,
    });
  });
});
