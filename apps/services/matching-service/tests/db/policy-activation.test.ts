// PL-006 tasks 3.4 and 4.5 (FR-050 to FR-056, NFR-006): PolicyVersion repository and concurrent activation
// against the real PostGIS container. One file on purpose: policy_version has a single "active" slot shared
// by every test, so these tests run one after another in one process.
//
// The values in the fixtures are TEST-ONLY. They are not product policy.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { PolicyIncompleteError } from "../../src/modules/matching/domain/policy-version.ts";
import type { NewPolicyVersion } from "../../src/modules/matching/infrastructure/prisma/policy-version.repository.ts";
import { makePolicy } from "../fixtures/matching-fixtures.ts";
import {
  TEST_RESOURCE_PREFIX,
  createHarness,
  deleteTestPolicyVersions,
  type Harness,
} from "../helpers/runtime.ts";

let h: Harness;
/** True when the table holds rows this suite did not create. The suite then refuses to touch the active slot. */
let foreignRows = false;

function newPolicy(label: string = randomUUID()): NewPolicyVersion {
  const policy = makePolicy();
  return {
    eligibilityParameters: policy.eligibilityParameters,
    scoringWeights: policy.scoringWeights,
    tieBreakers: policy.tieBreakers,
    reasonCodeCatalog: policy.reasonCodeCatalog,
    createdByUserId: `${TEST_RESOURCE_PREFIX}${label}`,
  };
}

const activeIds = async (): Promise<string[]> => {
  const result = await h.mig.query(
    "SELECT id::text AS id FROM matching.policy_version WHERE is_active",
  );
  return result.rows.map((row) => String(row["id"]));
};

before(async () => {
  h = await createHarness();
  const foreign = await h.mig.query(
    "SELECT count(*)::int AS n FROM matching.policy_version WHERE created_by_user_id NOT LIKE $1",
    [`${TEST_RESOURCE_PREFIX}%`],
  );
  foreignRows = Number(foreign.rows[0]?.["n"]) > 0;
  if (!foreignRows) await deleteTestPolicyVersions(h.mig);
});

beforeEach(async () => {
  // With foreign rows every test skips itself (the suite must not change the active version).
  if (foreignRows) return;
  await deleteTestPolicyVersions(h.mig);
});

after(async () => {
  try {
    if (!foreignRows) await deleteTestPolicyVersions(h.mig);
  } finally {
    await h.cleanup();
  }
});

describe("PolicyVersionRepository", () => {
  test("findActive is undefined when nothing is active: no default policy exists (FR-054)", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    const active = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.findActive(),
    );
    assert.equal(active, undefined);
  });

  test("create stores an inactive version with the supplied values and no invented defaults", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    const input = newPolicy();
    const created = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.create(input),
    );
    assert.equal(created.isActive, false);
    assert.equal(created.activatedAt, undefined);
    assert.deepEqual(
      created.eligibilityParameters,
      input.eligibilityParameters,
    );
    assert.deepEqual(created.scoringWeights, input.scoringWeights);
    assert.deepEqual(created.tieBreakers, input.tieBreakers);
    assert.deepEqual(created.reasonCodeCatalog, input.reasonCodeCatalog);
    assert.equal(created.createdByUserId, input.createdByUserId);
    const read = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.findById(created.id),
    );
    assert.deepEqual(read, created);
  });

  test("create rejects an incomplete version and writes nothing (FR-055)", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    const input = newPolicy("incomplete");
    const incomplete = { ...input, scoringWeights: {} } as NewPolicyVersion;
    await assert.rejects(
      h.uow.run((ctx) => ctx.repositories.policyVersions.create(incomplete)),
      (error: unknown) =>
        error instanceof PolicyIncompleteError &&
        error.missingFields.includes("scoringWeights"),
    );
    const count = await h.mig.query(
      "SELECT count(*)::int AS n FROM matching.policy_version WHERE created_by_user_id = $1",
      [input.createdByUserId],
    );
    assert.equal(Number(count.rows[0]?.["n"]), 0);
  });

  test("findById is undefined for an unknown id", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    const read = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.findById(randomUUID()),
    );
    assert.equal(read, undefined);
  });

  test("activate makes one version active, flips the previous one and keeps it readable (FR-051, FR-052, FR-056)", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    const a = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.create(newPolicy("a")),
    );
    const b = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.create(newPolicy("b")),
    );
    const at = new Date("2030-01-01T00:00:00.000Z");
    const first = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.activate(a.id, "it-admin-1", at),
    );
    assert.equal(first?.changed, true);
    assert.equal(first?.previousActiveId, undefined);
    assert.equal(first?.policy.isActive, true);
    assert.equal(first?.policy.activatedAt, at.toISOString());
    assert.equal(first?.policy.activatedByUserId, "it-admin-1");
    assert.deepEqual(await activeIds(), [a.id]);

    const second = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.activate(b.id, "it-admin-2"),
    );
    assert.equal(second?.changed, true);
    assert.equal(second?.previousActiveId, a.id);
    assert.deepEqual(await activeIds(), [b.id]);
    const active = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.findActive(),
    );
    assert.equal(active?.id, b.id);
    // The superseded version stays readable with its original content and activation record.
    const old = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.findById(a.id),
    );
    assert.equal(old?.isActive, false);
    assert.equal(old?.activatedByUserId, "it-admin-1");
    assert.deepEqual(old?.scoringWeights, a.scoringWeights);
  });

  test("activating the already-active version is a no-op (NFR-006)", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    const a = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.create(newPolicy()),
    );
    const first = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.activate(a.id, "it-admin-1"),
    );
    const again = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.activate(a.id, "it-admin-2"),
    );
    assert.equal(again?.changed, false);
    assert.equal(again?.policy.activatedAt, first?.policy.activatedAt);
    assert.equal(again?.policy.activatedByUserId, "it-admin-1");
    assert.deepEqual(await activeIds(), [a.id]);
  });

  test("activate returns undefined for an unknown id and changes nothing", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    const a = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.create(newPolicy()),
    );
    await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.activate(a.id, "it-admin-1"),
    );
    const result = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.activate(randomUUID(), "it-admin-2"),
    );
    assert.equal(result, undefined);
    assert.deepEqual(await activeIds(), [a.id]);
  });

  test("list returns newest first with keyset pagination, including inactive versions", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    const created = [];
    for (const label of ["l1", "l2", "l3"]) {
      created.push(
        await h.uow.run((ctx) =>
          ctx.repositories.policyVersions.create(newPolicy(label)),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const first = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.list({ limit: 2 }),
    );
    assert.deepEqual(
      first.map((p) => p.id),
      [created[2]?.id, created[1]?.id],
    );
    const last = first[first.length - 1];
    const rest = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.list({
        limit: 2,
        before: {
          createdAt: new Date(last?.createdAt ?? ""),
          id: last?.id ?? "",
        },
      }),
    );
    assert.deepEqual(
      rest.map((p) => p.id),
      [created[0]?.id],
    );
  });
});

describe("concurrent activation (testing.md, design: concurrency tests)", () => {
  test("two simultaneous activations leave exactly one active row and both calls succeed", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    for (let round = 0; round < 5; round += 1) {
      await deleteTestPolicyVersions(h.mig);
      const a = await h.uow.run((ctx) =>
        ctx.repositories.policyVersions.create(newPolicy("ca")),
      );
      const b = await h.uow.run((ctx) =>
        ctx.repositories.policyVersions.create(newPolicy("cb")),
      );
      const [ra, rb] = await Promise.all([
        h.uow.run((ctx) =>
          ctx.repositories.policyVersions.activate(a.id, "it-admin-a"),
        ),
        h.uow.run((ctx) =>
          ctx.repositories.policyVersions.activate(b.id, "it-admin-b"),
        ),
      ]);
      assert.ok(ra !== undefined && rb !== undefined);
      const active = await activeIds();
      assert.equal(
        active.length,
        1,
        `round ${String(round)}: exactly one active row`,
      );
      assert.ok(active[0] === a.id || active[0] === b.id);
      // The advisory lock serializes the two calls, so each one activates its own version in turn.
      const changedCount = [ra, rb].filter((r) => r.changed).length;
      assert.equal(changedCount, 2);
      const loser = active[0] === a.id ? b.id : a.id;
      const loserRow = await h.uow.run((ctx) =>
        ctx.repositories.policyVersions.findById(loser),
      );
      assert.equal(loserRow?.isActive, false);
    }
  });

  test("many simultaneous activations of the same version stay idempotent", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    const a = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.create(newPolicy("same")),
    );
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        h.uow.run((ctx) =>
          ctx.repositories.policyVersions.activate(
            a.id,
            `it-admin-${String(n)}`,
          ),
        ),
      ),
    );
    assert.equal(results.filter((r) => r?.changed === true).length, 1);
    assert.deepEqual(await activeIds(), [a.id]);
  });

  test("a failed activation transaction rolls back, leaving the previous version active", async (t) => {
    if (foreignRows) return t.skip("foreign rows");
    const a = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.create(newPolicy("ra")),
    );
    const b = await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.create(newPolicy("rb")),
    );
    await h.uow.run((ctx) =>
      ctx.repositories.policyVersions.activate(a.id, "it-admin-1"),
    );
    await assert.rejects(
      h.uow.run(async (ctx) => {
        await ctx.repositories.policyVersions.activate(b.id, "it-admin-2");
        throw new Error("simulated failure after activation");
      }),
      /simulated failure/,
    );
    assert.deepEqual(await activeIds(), [a.id]);
  });
});
