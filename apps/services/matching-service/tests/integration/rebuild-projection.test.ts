// PL-006 task 8.4: projection rebuild against the real local PostgreSQL/PostGIS (matching_rt) with stubbed
// snapshot sources. Validates: FR-007, AC-016.
//
// The suite owns the two rows of matching.projection_rebuild_state (kinds donation and organization) while it
// runs and deletes them before and after. Test projection rows are removed by id.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import {
  RebuildConflictError,
  readRebuildState,
  rebuildProjection,
  type RebuildProjectionDeps,
} from "../../src/modules/matching/application/rebuild-projection.ts";
import {
  SnapshotSourceError,
  type SnapshotPage,
  type SnapshotSource,
} from "../../src/modules/matching/application/ports/snapshot-source.ts";
import type { DonationProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/donation-projection.repository.ts";
import type { NgoProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/ngo-projection.repository.ts";
import { createHarness, type Harness } from "../helpers/runtime.ts";
import {
  donationRecord,
  FAR_LAT,
  FAR_LNG,
  ngoRecord,
} from "../messaging/support.ts";

const ACTOR = "it-matching:rebuild";
let h: Harness;

before(async () => {
  h = await createHarness();
  await clearState();
});
beforeEach(clearState);
after(async () => {
  try {
    await clearState();
    await h.mig.query(
      `DELETE FROM matching.outbox WHERE payload->>'aggregateId' IN
         (SELECT id::text FROM matching.audit_event WHERE actor = $1)`,
      [ACTOR],
    );
    await h.mig.query(`DELETE FROM matching.audit_event WHERE actor = $1`, [
      ACTOR,
    ]);
  } finally {
    await h.cleanup();
  }
});

async function clearState(): Promise<void> {
  await h.mig.query(`DELETE FROM matching.projection_rebuild_state`);
}

interface PagedSource<T> extends SnapshotSource<T> {
  readonly cursors: (string | null)[];
}

/** Pages `items` in order. The cursor is the index of the next item. `beforePage` runs before each page is returned. */
function pagedSource<T>(
  items: readonly T[],
  pageSize: number,
  beforePage?: (call: number, cursor: string | null) => Promise<void> | void,
): PagedSource<T> {
  const cursors: (string | null)[] = [];
  return {
    cursors,
    async fetchPage(cursor, limit): Promise<SnapshotPage<T>> {
      assert.equal(limit, pageSize, "the use case asks for batchSize items");
      cursors.push(cursor);
      await beforePage?.(cursors.length, cursor);
      const start = cursor === null ? 0 : Number(cursor);
      const end = start + pageSize;
      return {
        items: items.slice(start, end),
        skipped: 0,
        nextCursor: end >= items.length ? null : String(end),
      };
    },
  };
}

const emptyOrganization: SnapshotSource<NgoProjectionRecord> = {
  fetchPage: () =>
    Promise.reject(new Error("the organization source is not used here")),
};
const emptyDonation: SnapshotSource<DonationProjectionRecord> = {
  fetchPage: () =>
    Promise.reject(new Error("the donation source is not used here")),
};

function donationDeps(
  source: SnapshotSource<DonationProjectionRecord>,
  batchSize: number,
): RebuildProjectionDeps {
  return {
    uow: h.uow,
    sources: { donation: source, organization: emptyOrganization },
    batchSize,
  };
}

const donationRow = (id: string) =>
  h.uow.run((ctx) => ctx.repositories.donationProjections.findById(id));

/** Five donations stored at version 1 (the old state) and the snapshot records at version 2 (the new state). */
async function seedOldDonations(): Promise<{
  ids: string[];
  snapshots: DonationProjectionRecord[];
}> {
  const ids = [1, 2, 3, 4, 5].map(() => h.newDonationId());
  for (const id of ids) {
    await h.uow.run((ctx) =>
      ctx.repositories.donationProjections.upsertIfNewer(donationRecord(id)),
    );
  }
  const snapshots = ids.map((id) =>
    donationRecord(id, { aggregateVersion: 2, listingStatus: "PAUSED" }),
  );
  return { ids, snapshots };
}

describe("rebuild of the donation projection (FR-007, AC-016)", () => {
  test("interrupted after the first batch, it keeps that batch and resumes from the persisted cursor", async () => {
    const { ids, snapshots } = await seedOldDonations();
    const observed: {
      status: string | undefined;
      cursor: string | null | undefined;
      versions: (number | undefined)[];
    }[] = [];
    // First run: the owning service fails when the second page is requested.
    const failing = pagedSource(snapshots, 2, async (call, cursor) => {
      if (call === 2) {
        // What a concurrent reader sees between batch 1 and batch 2.
        const state = await readRebuildState({ uow: h.uow }, "donation");
        observed.push({
          status: state?.status,
          cursor: state?.cursor,
          versions: await Promise.all(
            ids.map(async (id) => (await donationRow(id))?.aggregateVersion),
          ),
        });
        assert.equal(cursor, "2");
        throw new SnapshotSourceError(
          "SNAPSHOT_SOURCE_UNAVAILABLE",
          "owner went away",
        );
      }
    });
    await assert.rejects(
      rebuildProjection(donationDeps(failing, 2), {
        kind: "donation",
        actor: ACTOR,
      }),
      SnapshotSourceError,
    );

    // Between the batches: the first batch is new, the rest is old, and the state says RUNNING (not final).
    assert.deepEqual(observed, [
      { status: "RUNNING", cursor: "2", versions: [2, 2, 1, 1, 1] },
    ]);
    const afterFailure = await readRebuildState({ uow: h.uow }, "donation");
    assert.equal(afterFailure?.status, "RUNNING");
    assert.equal(afterFailure?.cursor, "2");
    assert.equal(afterFailure?.batches, 1);
    assert.equal(afterFailure?.rowsApplied, 2);
    assert.equal(
      (await donationRow(ids[0] as string))?.listingStatus,
      "PAUSED",
    );
    assert.equal(
      (await donationRow(ids[2] as string))?.listingStatus,
      "PUBLISHED",
    );

    // Second run: resumes at "2", never asks for the first page again.
    const healthy = pagedSource(snapshots, 2);
    const result = await rebuildProjection(donationDeps(healthy, 2), {
      kind: "donation",
      actor: ACTOR,
      correlationId: "it-msg-rebuild",
    });
    assert.deepEqual(healthy.cursors, ["2", "4"]);
    assert.equal(result.resumed, true);
    assert.equal(result.resumedFromCursor, "2");
    assert.equal(result.batches, 2);
    assert.equal(result.rowsApplied, 3);
    assert.equal(result.state.status, "COMPLETED");
    assert.equal(result.state.cursor, null);
    assert.equal(result.state.batches, 3);
    assert.equal(result.state.rowsApplied, 5);
    for (const id of ids) {
      const row = await donationRow(id);
      assert.equal(row?.aggregateVersion, 2);
      assert.equal(row?.listingStatus, "PAUSED");
    }
  });

  test("a batch that fails in the database is rolled back whole and the cursor stays at the last good batch", async () => {
    const { ids, snapshots } = await seedOldDonations();
    // The fourth record violates the listing_status CHECK constraint, so batch 2 (records 3 and 4) fails.
    const poisoned = snapshots.map((record, index) =>
      index === 3
        ? ({
            ...record,
            listingStatus: "BOGUS",
          } as unknown as DonationProjectionRecord)
        : record,
    );
    await assert.rejects(
      rebuildProjection(donationDeps(pagedSource(poisoned, 2), 2), {
        kind: "donation",
        actor: ACTOR,
      }),
    );
    const state = await readRebuildState({ uow: h.uow }, "donation");
    assert.equal(state?.status, "RUNNING");
    assert.equal(state?.cursor, "2");
    assert.deepEqual(
      await Promise.all(
        ids.map(async (id) => (await donationRow(id))?.aggregateVersion),
      ),
      [2, 2, 1, 1, 1],
      "record 3 of the failed batch was rolled back with record 4",
    );

    const result = await rebuildProjection(
      donationDeps(pagedSource(snapshots, 2), 2),
      { kind: "donation", actor: ACTOR },
    );
    assert.equal(result.state.status, "COMPLETED");
    assert.equal((await donationRow(ids[3] as string))?.aggregateVersion, 2);
  });

  test("restart discards an unfinished run, and a finished run is followed by a fresh one", async () => {
    const { snapshots } = await seedOldDonations();
    const failing = pagedSource(snapshots, 2, (call) => {
      if (call === 2) throw new Error("stop");
    });
    await assert.rejects(
      rebuildProjection(donationDeps(failing, 2), {
        kind: "donation",
        actor: ACTOR,
      }),
    );
    const restarted = pagedSource(snapshots, 2);
    const result = await rebuildProjection(donationDeps(restarted, 2), {
      kind: "donation",
      actor: ACTOR,
      restart: true,
    });
    assert.equal(result.resumed, false);
    assert.deepEqual(restarted.cursors, [null, "2", "4"]);
    assert.equal(result.state.batches, 3);

    const again = pagedSource(snapshots, 2);
    const next = await rebuildProjection(donationDeps(again, 2), {
      kind: "donation",
      actor: ACTOR,
    });
    assert.equal(next.resumed, false, "COMPLETED is not resumed");
    assert.deepEqual(again.cursors, [null, "2", "4"]);
  });

  test("a snapshot never lowers a stored version, and one at the same version replaces the row", async () => {
    const lower = h.newDonationId();
    const same = h.newDonationId();
    await h.uow.run(async (ctx) => {
      await ctx.repositories.donationProjections.upsertIfNewer(
        donationRecord(lower, {
          aggregateVersion: 9,
          listingStatus: "CANCELLED",
        }),
      );
      await ctx.repositories.donationProjections.upsertIfNewer(
        donationRecord(same, { aggregateVersion: 4, quantity: 1 }),
      );
    });
    const result = await rebuildProjection(
      donationDeps(
        pagedSource(
          [
            donationRecord(lower, { aggregateVersion: 3 }),
            donationRecord(same, { aggregateVersion: 4, quantity: 8 }),
          ],
          2,
        ),
        2,
      ),
      { kind: "donation", actor: ACTOR },
    );
    assert.equal((await donationRow(lower))?.aggregateVersion, 9);
    assert.equal((await donationRow(lower))?.listingStatus, "CANCELLED");
    assert.equal((await donationRow(same))?.quantity, 8);
    assert.equal(result.rowsApplied, 1);
    assert.equal(result.rowsSkipped, 1);
  });

  test("a second caller that changes the state between batches makes the first stop with a conflict", async () => {
    const { snapshots } = await seedOldDonations();
    const source = pagedSource(snapshots, 2, async (call) => {
      if (call === 2) {
        await h.mig.query(
          `UPDATE matching.projection_rebuild_state SET cursor = 'other' WHERE projection_kind = 'donation'`,
        );
      }
    });
    await assert.rejects(
      rebuildProjection(donationDeps(source, 2), {
        kind: "donation",
        actor: ACTOR,
      }),
      RebuildConflictError,
    );
  });

  test("records who started, resumed and completed the run, with the correlation ID, and no private data", async () => {
    const { snapshots } = await seedOldDonations();
    await rebuildProjection(donationDeps(pagedSource(snapshots, 5), 5), {
      kind: "donation",
      actor: ACTOR,
      correlationId: "it-msg-rebuild-audit",
    });
    const rows = (
      await h.mig.query(
        `SELECT action, outcome, resource, correlation_id, metadata FROM matching.audit_event
          WHERE actor = $1 AND correlation_id = 'it-msg-rebuild-audit' ORDER BY occurred_at, action DESC`,
        [ACTOR],
      )
    ).rows;
    assert.deepEqual(
      rows.map((r) => [r["action"], r["outcome"], r["resource"]]),
      [
        [
          "PROJECTION_REBUILD_REQUESTED",
          "STARTED",
          "projection_rebuild:donation",
        ],
        [
          "PROJECTION_REBUILD_COMPLETED",
          "SUCCESS",
          "projection_rebuild:donation",
        ],
      ],
    );
    assert.deepEqual(rows[1]?.["metadata"], {
      projectionKind: "donation",
      rowCount: 5,
    });
  });

  test("rejects a batch size below 1 before touching anything", async () => {
    await assert.rejects(
      rebuildProjection(donationDeps(emptyDonation, 0), {
        kind: "donation",
        actor: ACTOR,
      }),
      RangeError,
    );
    assert.equal(await readRebuildState({ uow: h.uow }, "donation"), undefined);
  });
});

describe("rebuild of the organization projection (FR-007)", () => {
  test("replaces rows and service areas in batches and skips a record whose area cannot be stored", async () => {
    const ids = [
      h.newOrganizationId(),
      h.newOrganizationId(),
      h.newOrganizationId(),
    ];
    await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.upsertIfNewer(
        ngoRecord(ids[0] as string),
      ),
    );
    const snapshots: NgoProjectionRecord[] = [
      ngoRecord(ids[0] as string, {
        aggregateVersion: 2,
        verificationStatus: "VERIFIED",
        capabilityCodes: ["COLD_STORAGE"],
        capabilitySetVersion: 3,
        serviceAreas: [
          {
            kind: "RADIUS",
            centerLat: FAR_LAT,
            centerLng: FAR_LNG,
            radiusMeters: 1000,
          },
          {
            kind: "POLYGON",
            vertices: [
              { lat: FAR_LAT, lng: FAR_LNG },
              { lat: FAR_LAT, lng: FAR_LNG + 1 },
              { lat: FAR_LAT + 1, lng: FAR_LNG + 1 },
            ],
          },
        ],
      }),
      ngoRecord(ids[1] as string, {
        aggregateVersion: 1,
        verificationStatus: "SUSPENDED",
      }),
      ngoRecord(ids[2] as string, {
        aggregateVersion: 1,
        serviceAreas: [
          { kind: "RADIUS", centerLat: 123, centerLng: 72, radiusMeters: 1000 },
        ],
      }),
    ];
    const deps: RebuildProjectionDeps = {
      uow: h.uow,
      sources: {
        donation: emptyDonation,
        organization: pagedSource(snapshots, 2),
      },
      batchSize: 2,
    };
    const result = await rebuildProjection(deps, {
      kind: "organization",
      actor: ACTOR,
    });
    assert.equal(result.state.status, "COMPLETED");
    assert.equal(result.batches, 2);
    assert.equal(result.rowsApplied, 2);
    assert.equal(result.rowsSkipped, 1);
    const first = await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.findById(ids[0] as string),
    );
    assert.equal(first?.verificationStatus, "VERIFIED");
    assert.deepEqual(first?.capabilityCodes, ["COLD_STORAGE"]);
    assert.equal(first?.capabilitySetVersion, 3);
    assert.deepEqual(first?.serviceAreas.map((area) => area.kind).sort(), [
      "POLYGON",
      "RADIUS",
    ]);
    const second = await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.findById(ids[1] as string),
    );
    assert.equal(second?.verificationStatus, "SUSPENDED");
    assert.equal(
      await h.uow.run((ctx) =>
        ctx.repositories.ngoProjections.findById(ids[2] as string),
      ),
      undefined,
    );
  });
});
