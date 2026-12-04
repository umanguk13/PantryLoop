// Impact infrastructure integration tests (tasks 4.2-4.5, 5.1-5.2 idempotency core,
// 15.4 append-only part). Disposable PostgreSQL only; synthetic states built through
// the pure domain transitions. Not evidence of live event consumption.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { applyFunnelEvent } from "../../src/modules/impact/domain/funnel-state.ts";
import type {
  DonationFunnelState,
  FunnelEvent,
  Quantity,
} from "../../src/modules/impact/domain/funnel-state.ts";
import { withInboxGuard } from "../../src/modules/impact/infrastructure/messaging/inbox-guard.ts";
import { createPrismaClient } from "../../src/modules/impact/infrastructure/prisma/client.ts";
import { DashboardAggregateDailyRepository } from "../../src/modules/impact/infrastructure/prisma/dashboard-aggregate-daily.repository.ts";
import { DonationImpactStateRepository } from "../../src/modules/impact/infrastructure/prisma/donation-impact-state.repository.ts";
import { EstimationAssumptionRepository } from "../../src/modules/impact/infrastructure/prisma/estimation-assumption.repository.ts";
import { QuantityDiscrepancyAdjustmentRepository } from "../../src/modules/impact/infrastructure/prisma/quantity-discrepancy-adjustment.repository.ts";

const databaseUrl = process.env["PL010_TEST_DATABASE_URL"];
const skip = !databaseUrl
  ? "requires an explicitly configured disposable impact database"
  : false;

const q = (amount: string): Quantity => ({ amount, unitCode: "KG" });

function completedState(input: {
  donationId: string;
  donorOrganizationId: string;
  ngoOrganizationId: string;
  listed: string;
  received: string;
}): DonationFunnelState {
  const steps: FunnelEvent[] = [
    {
      type: "DonationPublished",
      eventId: randomUUID(),
      aggregateVersion: 1,
      payload: {
        donationId: input.donationId,
        donorOrganizationId: input.donorOrganizationId,
        quantity: q(input.listed),
        categoryCode: "COOKED",
        localityLabel: "Navrangpura",
        occurredAtUtc: "2026-11-30T10:00:00.000Z",
      },
    },
    {
      type: "DonationReserved",
      eventId: randomUUID(),
      aggregateVersion: 1,
      payload: {
        ngoOrganizationId: input.ngoOrganizationId,
        fulfillmentMode: "NGO_SELF_PICKUP",
      },
    },
    {
      type: "RecipientReceiptConfirmed",
      eventId: randomUUID(),
      aggregateVersion: 1,
      payload: { quantity: q(input.received) },
    },
    {
      type: "DonationCompleted",
      eventId: randomUUID(),
      aggregateVersion: 1,
      payload: { occurredAtUtc: "2026-12-01T09:00:00.000Z" },
    },
  ];
  let state: DonationFunnelState | undefined;
  for (const step of steps) {
    const result = applyFunnelEvent(state, step);
    if (result === "STALE_IGNORED") throw new Error("unexpected stale");
    state = result.next;
  }
  if (!state) throw new Error("state missing");
  return state;
}

test(
  "impact repositories are idempotent, scope-bound and append-only",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    const prisma = createPrismaClient(databaseUrl);
    const donorOrg = randomUUID();
    const ngoOrg = randomUUID();
    const otherOrg = randomUUID();
    const donationId = randomUUID();
    const state = completedState({
      donationId,
      donorOrganizationId: donorOrg,
      ngoOrganizationId: ngoOrg,
      listed: "10",
      received: "9",
    });
    try {
      // 4.2: row-level idempotent upsert round-trips the exact funnel state.
      await prisma.$transaction((tx) =>
        new DonationImpactStateRepository(tx).upsertFromEvent(state),
      );
      await prisma.$transaction((tx) =>
        new DonationImpactStateRepository(tx).upsertFromEvent(state),
      );
      assert.equal(
        await prisma.donationImpactState.count({ where: { donationId } }),
        1,
      );
      const loaded = await prisma.$transaction((tx) =>
        new DonationImpactStateRepository(tx).findByDonationId(donationId),
      );
      assert.deepEqual(loaded, state);

      // 4.2: aggregation is bounded by the caller's RoleScope.
      const aggregate = (scope: {
        isPlatformAdmin: boolean;
        organizationIds: readonly string[];
        hasAdminRole: boolean;
      }) =>
        prisma.$transaction((tx) =>
          new DonationImpactStateRepository(tx).aggregateForOrganizations(
            scope,
            {},
          ),
        );
      const donorView = await aggregate({
        isPlatformAdmin: false,
        organizationIds: [donorOrg],
        hasAdminRole: false,
      });
      assert.equal(donorView.verifiedCompletedQuantitySum, "9");
      assert.equal(donorView.completedDonationCount, 1);
      const strangerView = await aggregate({
        isPlatformAdmin: false,
        organizationIds: [otherOrg],
        hasAdminRole: false,
      });
      assert.equal(strangerView.verifiedCompletedQuantitySum, "0");
      assert.equal(strangerView.completedDonationCount, 0);
      const emptyScope = await aggregate({
        isPlatformAdmin: false,
        organizationIds: [],
        hasAdminRole: false,
      });
      assert.equal(emptyScope.listedQuantitySum, "0");
      const filtered = await prisma.$transaction((tx) =>
        new DonationImpactStateRepository(tx).aggregateForOrganizations(
          {
            isPlatformAdmin: false,
            organizationIds: [ngoOrg],
            hasAdminRole: false,
          },
          { categoryCode: "UNRELATED" },
        ),
      );
      assert.equal(filtered.completedDonationCount, 0);

      // 4.3: discrepancy history is append-only for the runtime role (15.4).
      await prisma.$transaction((tx) =>
        new QuantityDiscrepancyAdjustmentRepository(tx).append({
          donationId,
          previousQuantity: q("9"),
          newQuantity: q("8"),
          reasonCode: "SPOILAGE",
          sourceEventId: randomUUID(),
        }),
      );
      const history = await prisma.$transaction((tx) =>
        new QuantityDiscrepancyAdjustmentRepository(tx).listByDonation(
          donationId,
        ),
      );
      assert.equal(history.length, 1);
      assert.equal(history[0]?.reasonCode, "SPOILAGE");
      await assert.rejects(
        prisma.$executeRaw`UPDATE "impact"."quantity_discrepancy_adjustment" SET "reason_code" = 'X' WHERE "donation_id" = ${donationId}::uuid`,
      );
      await assert.rejects(
        prisma.$executeRaw`DELETE FROM "impact"."quantity_discrepancy_adjustment" WHERE "donation_id" = ${donationId}::uuid`,
      );

      // 4.3: assumption lookup returns undefined without a row, never a default.
      const estimateType = `TEST_${randomUUID().slice(0, 8)}`;
      const none = await prisma.$transaction((tx) =>
        new EstimationAssumptionRepository(tx).findEffective(
          estimateType,
          "2026-12-01T00:00:00.000Z",
        ),
      );
      assert.equal(none, undefined);
      await prisma.estimationAssumption.createMany({
        data: [
          {
            estimateType,
            version: 1,
            factor: "2",
            sourceCitation: "v1",
            effectiveFrom: new Date("2026-01-01T00:00:00Z"),
            effectiveTo: new Date("2026-06-30T23:59:59Z"),
          },
          {
            estimateType,
            version: 2,
            factor: "2.5",
            sourceCitation: "v2",
            effectiveFrom: new Date("2026-07-01T00:00:00Z"),
          },
        ],
      });
      const effective = await prisma.$transaction((tx) =>
        new EstimationAssumptionRepository(tx).findEffective(
          estimateType,
          "2026-12-01T00:00:00.000Z",
        ),
      );
      assert.equal(effective?.version, 2);
      assert.equal(effective?.factor, "2.5");
      const early = await prisma.$transaction((tx) =>
        new EstimationAssumptionRepository(tx).findEffective(
          estimateType,
          "2026-03-01T00:00:00.000Z",
        ),
      );
      assert.equal(early?.version, 1);

      // 4.4: rollup deltas accumulate once per applied event, summed at read time.
      const key = {
        organizationId: donorOrg,
        timeBucket: "2026-11-30",
        unitCode: "KG",
        fulfillmentMode: "NGO_SELF_PICKUP" as const,
        localityLabel: "Navrangpura",
        categoryCode: "COOKED",
      };
      await prisma.$transaction(async (tx) => {
        const rollups = new DashboardAggregateDailyRepository(tx);
        await rollups.upsertRollupDelta(key, { listedQuantitySum: "10" });
        await rollups.upsertRollupDelta(key, {
          verifiedCompletedQuantitySum: "9",
          completedDonationCount: 1,
        });
        await rollups.upsertRollupDelta(
          { ...key, timeBucket: "2026-12-02" },
          { listedQuantitySum: "4" },
        );
      });
      const daily = await prisma.$transaction((tx) =>
        new DashboardAggregateDailyRepository(tx).queryRollups(
          {
            isPlatformAdmin: false,
            organizationIds: [donorOrg],
            hasAdminRole: false,
          },
          {},
          "day",
        ),
      );
      assert.deepEqual(
        daily.map((row) => [
          row.timeBucket,
          row.listedQuantitySum,
          row.verifiedCompletedQuantitySum,
          row.completedDonationCount,
        ]),
        [
          ["2026-11-30", "10", "9", 1],
          ["2026-12-02", "4", "0", 0],
        ],
      );
      const monthly = await prisma.$transaction((tx) =>
        new DashboardAggregateDailyRepository(tx).queryRollups(
          {
            isPlatformAdmin: false,
            organizationIds: [donorOrg],
            hasAdminRole: false,
          },
          {},
          "month",
        ),
      );
      assert.deepEqual(
        monthly.map((row) => [row.timeBucket, row.listedQuantitySum]),
        [
          ["2026-11", "10"],
          ["2026-12", "4"],
        ],
      );
      const foreignRollups = await prisma.$transaction((tx) =>
        new DashboardAggregateDailyRepository(tx).queryRollups(
          {
            isPlatformAdmin: false,
            organizationIds: [otherOrg],
            hasAdminRole: false,
          },
          {},
          "day",
        ),
      );
      assert.deepEqual(foreignRollups, []);

      // 4.5: a mid-transaction failure leaves no partial row anywhere.
      const ghost = randomUUID();
      await assert.rejects(
        prisma.$transaction(async (tx) => {
          await new DonationImpactStateRepository(tx).upsertFromEvent({
            ...state,
            donationId: ghost,
          });
          await new QuantityDiscrepancyAdjustmentRepository(tx).append({
            donationId: ghost,
            previousQuantity: q("9"),
            newQuantity: q("1"),
            reasonCode: "ROLLBACK",
            sourceEventId: randomUUID(),
          });
          await new DashboardAggregateDailyRepository(tx).upsertRollupDelta(
            { ...key, timeBucket: "2026-12-03" },
            { listedQuantitySum: "1" },
          );
          throw new Error("deliberate rollback");
        }),
      );
      assert.equal(
        await prisma.donationImpactState.count({
          where: { donationId: ghost },
        }),
        0,
      );
      assert.equal(
        await prisma.quantityDiscrepancyAdjustment.count({
          where: { donationId: ghost },
        }),
        0,
      );
      assert.equal(
        await prisma.dashboardAggregateDaily.count({
          where: { organizationId: donorOrg, timeBucket: "2026-12-03" },
        }),
        0,
      );
    } finally {
      await prisma.$disconnect();
    }
  },
);

test(
  "the inbox guard makes event processing idempotent by eventId",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    const prisma = createPrismaClient(databaseUrl);
    const consumer = `impact-test-${randomUUID().slice(0, 8)}`;
    try {
      // First delivery runs the work exactly once.
      let runs = 0;
      const eventId = randomUUID();
      const first = await withInboxGuard(
        prisma,
        eventId,
        consumer,
        async () => {
          runs++;
          return "done" as const;
        },
      );
      assert.equal(first, "done");
      // Redelivery is a guaranteed no-op (Property 1 core).
      const second = await withInboxGuard(
        prisma,
        eventId,
        consumer,
        async () => {
          runs++;
          return "done" as const;
        },
      );
      assert.equal(second, "ALREADY_PROCESSED");
      assert.equal(runs, 1);

      // Two concurrent deliveries of one new event produce exactly one effect.
      const concurrentId = randomUUID();
      let effects = 0;
      const results = await Promise.allSettled(
        [1, 2].map(() =>
          withInboxGuard(prisma, concurrentId, consumer, async () => {
            effects++;
            return "ok" as const;
          }),
        ),
      );
      const fulfilled = results
        .filter(
          (
            entry,
          ): entry is PromiseFulfilledResult<"ok" | "ALREADY_PROCESSED"> =>
            entry.status === "fulfilled",
        )
        .map((entry) => entry.value);
      assert.equal(effects, 1);
      assert.equal(fulfilled.filter((value) => value === "ok").length, 1);

      // A failed work leaves no Inbox row, so a retry applies the effect.
      const failingId = randomUUID();
      await assert.rejects(
        withInboxGuard(prisma, failingId, consumer, async () => {
          throw new Error("work failed");
        }),
      );
      assert.equal(
        await prisma.inbox.count({
          where: { eventId: failingId, consumer },
        }),
        0,
      );
      const retried = await withInboxGuard(
        prisma,
        failingId,
        consumer,
        async () => "recovered" as const,
      );
      assert.equal(retried, "recovered");
    } finally {
      await prisma.$disconnect();
    }
  },
);
