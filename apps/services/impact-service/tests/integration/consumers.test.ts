// Consumer integration tests (tasks 5.3, 5.6, 5.7, correlatable 5.5; messaging rules
// of 5.9 at the handler level). Real registered event schemas and a disposable
// PostgreSQL database; no broker and no shared environment. Transport-level
// dead-letter delivery itself is exercised by the PL-000 AmqpConsumer tests.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  consumeImpactEvent,
  EventSchemaInvalidError,
} from "../../src/modules/impact/application/consumers/consume-impact-event.ts";
import { createImpactEventHandler } from "../../src/messaging/impact-event-handler.ts";
import { createPrismaClient } from "../../src/modules/impact/infrastructure/prisma/client.ts";
import { assertNoPrivateData } from "../support/assert-no-private-data.ts";

const databaseUrl = process.env["PL010_TEST_DATABASE_URL"];
const skip = !databaseUrl
  ? "requires an explicitly configured disposable impact database"
  : false;

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
  child: () => silentLogger,
} as unknown as import("@pantryloop/backend-common").Logger;

const envelope = (
  eventType: string,
  payload: Record<string, unknown>,
  occurredAt = "2026-12-01T10:00:00.000Z",
): EventEnvelope => ({
  eventId: randomUUID(),
  eventType,
  schemaVersion: 1,
  occurredAt,
  correlationId: "pl010-consumer-test",
  causationId: null,
  producer: "test-producer",
  aggregateId: String(
    payload["donationId"] ?? payload["organizationId"] ?? "x",
  ),
  payload,
});

test(
  "impact consumers apply, deduplicate and fail safely on the real contracts",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    const prisma = createPrismaClient(databaseUrl);
    const consumer = `impact-consumer-${randomUUID().slice(0, 8)}`;
    const deps = { client: prisma, consumer };
    const donationId = randomUUID();
    const donorOrg = randomUUID();
    const ngoOrg = randomUUID();
    const reservationId = randomUUID();
    const published = envelope("DonationPublished", {
      donationId,
      donorOrganizationId: donorOrg,
      aggregateVersion: 1,
      categoryCode: "COOKED",
      originalQuantity: "10",
      originalUnitCode: "KG",
      collectionDeadlineAt: "2026-12-02T10:00:00.000Z",
    });
    try {
      // Out-of-order receipt before publication: retried, never partially applied.
      await assert.rejects(
        consumeImpactEvent(
          deps,
          envelope("RecipientReceiptConfirmed", {
            fulfillmentId: randomUUID(),
            reservationId,
            recipientReceivedQuantity: "9",
            unitCode: "KG",
            aggregateVersion: 1,
          }),
          "pl010-test",
        ),
      );
      assert.equal(await prisma.inbox.count({ where: { consumer } }), 0);

      // The donor journey through the real schemas.
      assert.equal(
        await consumeImpactEvent(deps, published, "pl010-test"),
        "APPLIED",
      );
      // Duplicate redelivery of the same eventId has no additional effect.
      assert.equal(
        await consumeImpactEvent(deps, published, "pl010-test"),
        "ALREADY_PROCESSED",
      );
      // A stale version of the same type is ignored, not reapplied.
      assert.equal(
        await consumeImpactEvent(
          deps,
          envelope("DonationPublished", {
            donationId,
            donorOrganizationId: donorOrg,
            aggregateVersion: 1,
            categoryCode: "COOKED",
            originalQuantity: "999",
            originalUnitCode: "KG",
            collectionDeadlineAt: "2026-12-02T10:00:00.000Z",
          }),
          "pl010-test",
        ),
        "STALE_IGNORED",
      );
      assert.equal(
        await consumeImpactEvent(
          deps,
          envelope("DonationReserved", {
            reservationId,
            donationId,
            ngoOrganizationId: ngoOrg,
            fulfillmentMode: "NGO_SELF_PICKUP",
            aggregateVersion: 1,
            occurredAt: "2026-12-01T10:05:00.000Z",
          }),
          "pl010-test",
        ),
        "APPLIED",
      );
      // RecipientReceiptConfirmed correlates through the stored reservationId.
      assert.equal(
        await consumeImpactEvent(
          deps,
          envelope("RecipientReceiptConfirmed", {
            fulfillmentId: randomUUID(),
            reservationId,
            recipientReceivedQuantity: "9",
            unitCode: "KG",
            aggregateVersion: 2,
          }),
          "pl010-test",
        ),
        "APPLIED",
      );
      assert.equal(
        await consumeImpactEvent(
          deps,
          envelope("DonationCompleted", {
            completionId: randomUUID(),
            fulfillmentId: randomUUID(),
            donationId,
            reservationId,
            verifiedQuantity: "9",
            unitCode: "KG",
            aggregateVersion: 3,
          }),
          "pl010-test",
        ),
        "APPLIED",
      );
      const state = await prisma.donationImpactState.findUnique({
        where: { donationId },
      });
      assert.equal(state?.completionOutcome, "COMPLETED");
      assert.equal(state?.listedQuantity?.toString(), "10");
      assert.equal(state?.reservedQuantity?.toString(), "10");
      assert.equal(state?.recipientConfirmedQuantity?.toString(), "9");
      assert.equal(state?.verifiedCompletedQuantity?.toString(), "9");
      // Delivery/pickup quantities were never touched (quantities stay separate).
      assert.equal(state?.handedOverQuantity, null);
      assert.equal(state?.deliveredQuantity, null);
      assertNoPrivateData(state);

      // Task 5.8: the rollup carries donor, NGO and platform-wide rows.
      for (const organizationId of [donorOrg, ngoOrg, null]) {
        const rows = await prisma.dashboardAggregateDaily.findMany({
          where: { organizationId, timeBucket: "2026-12-01" },
        });
        const verified = rows.reduce(
          (sum, row) => sum + Number(row.verifiedCompletedQuantitySum),
          0,
        );
        const completed = rows.reduce(
          (sum, row) => sum + row.completedDonationCount,
          0,
        );
        assert.equal(verified, 9, String(organizationId));
        assert.equal(completed, 1, String(organizationId));
      }

      // A donation that ends without completion never counts as impact (5.6).
      const endedDonation = randomUUID();
      await consumeImpactEvent(
        deps,
        envelope("DonationPublished", {
          donationId: endedDonation,
          donorOrganizationId: donorOrg,
          aggregateVersion: 1,
          categoryCode: "COOKED",
          originalQuantity: "5",
          originalUnitCode: "KG",
          collectionDeadlineAt: "2026-12-02T10:00:00.000Z",
        }),
        "pl010-test",
      );
      assert.equal(
        await consumeImpactEvent(
          deps,
          envelope("DonationExpired", {
            donationId: endedDonation,
            aggregateVersion: 2,
          }),
          "pl010-test",
        ),
        "APPLIED",
      );
      const ended = await prisma.donationImpactState.findUnique({
        where: { donationId: endedDonation },
      });
      assert.equal(ended?.completionOutcome, "ENDED_WITHOUT_COMPLETION");
      assert.equal(ended?.verifiedCompletedQuantity, null);

      // Task 5.7: organization status events are Inbox-only acknowledgements.
      const suspension = envelope("OrganizationSuspended", {
        organizationId: donorOrg,
        aggregateVersion: 1,
        previousStatus: "VERIFIED",
      });
      assert.equal(
        await consumeImpactEvent(deps, suspension, "pl010-test"),
        "APPLIED",
      );
      assert.equal(
        await consumeImpactEvent(deps, suspension, "pl010-test"),
        "ALREADY_PROCESSED",
      );

      // Tasks 5.4/5.5 blocked part: fulfillmentId-only events are acknowledged
      // without any effect and without an Inbox record, so an approved contract
      // revision can replay them.
      const blocked = envelope("FulfillmentPickedUp", {
        fulfillmentId: randomUUID(),
        custodyKind: "NGO",
        quantity: "9",
        unitCode: "KG",
        aggregateVersion: 1,
      });
      assert.equal(
        await consumeImpactEvent(deps, blocked, "pl010-test"),
        "BLOCKED_UNCORRELATED",
      );
      assert.equal(
        await prisma.inbox.count({
          where: { eventId: blocked.eventId, consumer },
        }),
        0,
      );

      // A schema-invalid payload is non-retryable and records nothing (FS-012).
      const malformed = envelope("DonationPublished", {
        donationId,
        donorOrganizationId: donorOrg,
        aggregateVersion: 9,
      });
      await assert.rejects(
        consumeImpactEvent(deps, malformed, "pl010-test"),
        EventSchemaInvalidError,
      );
      assert.equal(
        await prisma.inbox.count({
          where: { eventId: malformed.eventId, consumer },
        }),
        0,
      );

      // Handler-level bounded retry: a transient failure retries with backoff
      // then rethrows for the dead-letter exchange; schema-invalid skips retry.
      const sleeps: number[] = [];
      const handler = createImpactEventHandler({
        client: prisma,
        consumer,
        logger: silentLogger,
        retry: { maxAttempts: 3, baseDelayMs: 10 },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      });
      await assert.rejects(
        handler(
          envelope("RecipientReceiptConfirmed", {
            fulfillmentId: randomUUID(),
            reservationId: randomUUID(), // Unknown reservation: transient.
            recipientReceivedQuantity: "1",
            unitCode: "KG",
            aggregateVersion: 1,
          }),
          { correlationId: "pl010-test" },
        ),
      );
      assert.deepEqual(sleeps, [10, 20]);
      sleeps.length = 0;
      await assert.rejects(
        handler(malformed, { correlationId: "pl010-test" }),
        EventSchemaInvalidError,
      );
      assert.deepEqual(sleeps, []);

      // Two concurrent deliveries of one new event create exactly one effect.
      const concurrentDonation = randomUUID();
      const concurrent = envelope("DonationPublished", {
        donationId: concurrentDonation,
        donorOrganizationId: donorOrg,
        aggregateVersion: 1,
        categoryCode: "COOKED",
        originalQuantity: "3",
        originalUnitCode: "KG",
        collectionDeadlineAt: "2026-12-02T10:00:00.000Z",
      });
      const results = await Promise.all(
        [1, 2].map(() => consumeImpactEvent(deps, concurrent, "pl010-test")),
      );
      assert.deepEqual(results.sort(), ["ALREADY_PROCESSED", "APPLIED"]);
      assert.equal(
        await prisma.donationImpactState.count({
          where: { donationId: concurrentDonation },
        }),
        1,
      );
    } finally {
      await prisma.$disconnect();
    }
  },
);
