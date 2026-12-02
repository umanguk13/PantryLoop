// PL-006 tasks 7.1, 7.2, 7.4: the event-consumption use cases against the real local PostgreSQL (matching_rt).
// Validates: FR-003 to FR-006, EVT-001 to EVT-003, EVT-006, AC-011, AC-012, AC-013 (use-case level).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { consumeDonationEvent } from "../../src/modules/matching/application/consume-donation-event.ts";
import { EventSchemaInvalidError } from "../../src/modules/matching/application/consume-event-common.ts";
import { consumeOrganizationEvent } from "../../src/modules/matching/application/consume-organization-event.ts";
import { createHarness, type Harness } from "../helpers/runtime.ts";
import {
  cleanupConsumerRows,
  donationRecord,
  envelope,
  FAR_LAT,
  malformedPayload,
  ngoRecord,
  validPayload,
} from "./support.ts";

const CORR = "it-msg-usecase";
let h: Harness;
const usedIds: string[] = [];

before(async () => {
  h = await createHarness();
});
after(async () => {
  try {
    await cleanupConsumerRows(h, usedIds);
  } finally {
    await h.cleanup();
  }
});

const donationId = (): string => {
  const id = h.newDonationId();
  usedIds.push(id);
  return id;
};
const organizationId = (): string => {
  const id = h.newOrganizationId();
  usedIds.push(id);
  return id;
};
const donationRow = (id: string) =>
  h.uow.run((ctx) => ctx.repositories.donationProjections.findById(id));
const ngoRow = (id: string) =>
  h.uow.run((ctx) => ctx.repositories.ngoProjections.findById(id));
const seedDonation = async (id: string, version = 1) => {
  await h.uow.run((ctx) =>
    ctx.repositories.donationProjections.upsertIfNewer(
      donationRecord(id, { aggregateVersion: version }),
    ),
  );
};
const seedNgo = async (id: string, version = 1) => {
  await h.uow.run((ctx) =>
    ctx.repositories.ngoProjections.upsertIfNewer(
      ngoRecord(id, { aggregateVersion: version }),
    ),
  );
};
const inboxCount = async (eventId: string): Promise<number> =>
  Number(
    (
      await h.mig.query(
        `SELECT count(*)::int AS n FROM matching.inbox WHERE event_id = $1::uuid`,
        [eventId],
      )
    ).rows[0]?.["n"],
  );

describe("Organization events map onto NgoProjection (task 7.1)", () => {
  test("Verified, Suspended and capability events patch the stored row and keep the rest", async () => {
    const id = organizationId();
    await seedNgo(id, 1);
    const apply = (type: string, version: number) =>
      consumeOrganizationEvent(
        { uow: h.uow },
        envelope(h, type, id, validPayload(type, id, version)),
        CORR,
      );

    assert.deepEqual(await apply("OrganizationVerified", 2), {
      outcome: "APPLIED",
      aggregateVersion: 2,
    });
    let row = await ngoRow(id);
    assert.equal(row?.verificationStatus, "VERIFIED");
    assert.equal(row?.serviceAreas.length, 1, "service areas are kept");
    assert.deepEqual(row?.capabilityCodes, ["AMBIENT"]);

    await apply("OrganizationSuspended", 3);
    assert.equal((await ngoRow(id))?.verificationStatus, "SUSPENDED");

    await apply("NgoCapabilitiesChanged", 4);
    row = await ngoRow(id);
    assert.deepEqual(row?.capabilityCodes, ["COLD_STORAGE"]);
    assert.equal(row?.capabilitySetVersion, 2);
    assert.equal(row?.verificationStatus, "SUSPENDED");
    assert.equal(row?.aggregateVersion, 4);
  });

  test("OrganizationServiceAreaChanged carries ids only, so it changes nothing and asks for a snapshot", async () => {
    const id = organizationId();
    await seedNgo(id, 2);
    const result = await consumeOrganizationEvent(
      { uow: h.uow },
      envelope(
        h,
        "OrganizationServiceAreaChanged",
        id,
        validPayload("OrganizationServiceAreaChanged", id, 3),
      ),
      CORR,
    );
    assert.deepEqual(result, {
      outcome: "NEEDS_SNAPSHOT",
      reason: "CONTENT_NOT_IN_EVENT",
      aggregateVersion: 3,
    });
    assert.equal((await ngoRow(id))?.aggregateVersion, 2);
  });

  test("an event for an organization with no row creates none (the type is not in the event)", async () => {
    const id = organizationId();
    const event = envelope(
      h,
      "OrganizationVerified",
      id,
      validPayload("OrganizationVerified", id, 1),
    );
    const result = await consumeOrganizationEvent({ uow: h.uow }, event, CORR);
    assert.equal(result.outcome, "NEEDS_SNAPSHOT");
    assert.equal(await ngoRow(id), undefined);
    assert.equal(await inboxCount(event.eventId), 1, "the event is claimed");
  });
});

describe("Donation events map onto DonationProjection (task 7.2)", () => {
  test("status events set the listing status and keep location, window and tags", async () => {
    const id = donationId();
    await seedDonation(id, 1);
    const apply = (type: string, version: number) =>
      consumeDonationEvent(
        { uow: h.uow },
        envelope(h, type, id, validPayload(type, id, version)),
        CORR,
      );
    await apply("DonationPaused", 2);
    assert.equal((await donationRow(id))?.listingStatus, "PAUSED");
    await apply("DonationReserved", 3);
    assert.equal((await donationRow(id))?.listingStatus, "RESERVED");
    await apply("DonationCompleted", 4);
    assert.equal((await donationRow(id))?.listingStatus, "COMPLETED");
    await apply("DonationCancelled", 5);
    assert.equal((await donationRow(id))?.listingStatus, "CANCELLED");
    await apply("DonationExpired", 6);
    const row = await donationRow(id);
    assert.equal(row?.listingStatus, "EXPIRED");
    assert.equal(row?.aggregateVersion, 6);
    assert.equal(row?.approxLat, FAR_LAT);
    assert.equal(row?.approxPrecisionMeters, 500);
    assert.deepEqual(row?.handlingStorageTags, ["AMBIENT"]);
  });

  test("DonationPublished sets status, category, quantity, unit and deadline from the payload", async () => {
    const id = donationId();
    await seedDonation(id, 1);
    await consumeDonationEvent(
      { uow: h.uow },
      envelope(
        h,
        "DonationPublished",
        id,
        validPayload("DonationPublished", id, 2),
      ),
      CORR,
    );
    const row = await donationRow(id);
    assert.equal(row?.listingStatus, "PUBLISHED");
    assert.equal(row?.categoryCode, "COOKED");
    assert.equal(row?.quantity, 12.5);
    assert.equal(row?.unit, "kg");
    assert.equal(row?.collectionDeadline, "2020-01-01T12:00:00.000Z");
  });

  test("DonationUpdated lists field codes only, and an unknown donation has no row to patch", async () => {
    const id = donationId();
    await seedDonation(id, 1);
    const updated = await consumeDonationEvent(
      { uow: h.uow },
      envelope(
        h,
        "DonationUpdated",
        id,
        validPayload("DonationUpdated", id, 2),
      ),
      CORR,
    );
    assert.equal(updated.outcome, "NEEDS_SNAPSHOT");
    assert.equal((await donationRow(id))?.aggregateVersion, 1);

    const unknown = donationId();
    const published = await consumeDonationEvent(
      { uow: h.uow },
      envelope(
        h,
        "DonationPublished",
        unknown,
        validPayload("DonationPublished", unknown, 1),
      ),
      CORR,
    );
    assert.deepEqual(published, {
      outcome: "NEEDS_SNAPSHOT",
      reason: "NO_BASE_ROW",
      aggregateVersion: 1,
    });
    assert.equal(await donationRow(unknown), undefined);
  });
});

describe("version order, replay and schema validation", () => {
  test("AC-011: a stale event leaves the higher version in place, whatever the delivery order", async () => {
    for (const order of [
      [3, 2],
      [2, 3],
    ] as const) {
      const id = donationId();
      await seedDonation(id, 1);
      const outcomes: string[] = [];
      for (const version of order) {
        const type = version === 3 ? "DonationCancelled" : "DonationPaused";
        const result = await consumeDonationEvent(
          { uow: h.uow },
          envelope(h, type, id, validPayload(type, id, version)),
          CORR,
        );
        outcomes.push(result.outcome);
      }
      const row = await donationRow(id);
      assert.equal(row?.aggregateVersion, 3, `order ${order.join(",")}`);
      assert.equal(row?.listingStatus, "CANCELLED", `order ${order.join(",")}`);
      assert.equal(
        outcomes.filter((o) => o === "STALE").length,
        order[0] === 3 ? 1 : 0,
      );
    }
  });

  test("AC-012: a redelivered eventId has no further effect and writes no second audit row", async () => {
    const id = donationId();
    await seedDonation(id, 1);
    const event = envelope(
      h,
      "DonationPaused",
      id,
      validPayload("DonationPaused", id, 2),
    );
    const first = await consumeDonationEvent({ uow: h.uow }, event, CORR);
    // The row moves on, so a replay that re-applied would be visible.
    await h.uow.run((ctx) =>
      ctx.repositories.donationProjections.upsertIfNewer(
        donationRecord(id, { aggregateVersion: 9, listingStatus: "CANCELLED" }),
      ),
    );
    const second = await consumeDonationEvent({ uow: h.uow }, event, CORR);
    assert.equal(first.outcome, "APPLIED");
    assert.deepEqual(second, { outcome: "DUPLICATE" });
    assert.equal((await donationRow(id))?.aggregateVersion, 9);
    assert.equal(await inboxCount(event.eventId), 1);
    const audits = await h.mig.query(
      `SELECT count(*)::int AS n FROM matching.audit_event WHERE resource = $1`,
      [`donation_projection:${id}`],
    );
    assert.equal(audits.rows[0]?.["n"], 1);
  });

  test("the same event delivered concurrently is applied once", async () => {
    const id = donationId();
    await seedDonation(id, 1);
    const event = envelope(
      h,
      "DonationPaused",
      id,
      validPayload("DonationPaused", id, 2),
    );
    const results = await Promise.all([
      consumeDonationEvent({ uow: h.uow }, event, CORR),
      consumeDonationEvent({ uow: h.uow }, event, CORR),
      consumeDonationEvent({ uow: h.uow }, event, CORR),
    ]);
    assert.deepEqual(results.map((r) => r.outcome).sort(), [
      "APPLIED",
      "DUPLICATE",
      "DUPLICATE",
    ]);
  });

  test("AC-013: a payload that fails its schema throws before any database access, for every event type", async () => {
    const orgId = organizationId();
    const donId = donationId();
    await seedNgo(orgId, 1);
    await seedDonation(donId, 1);
    const types = [
      "OrganizationVerified",
      "OrganizationSuspended",
      "NgoCapabilitiesChanged",
      "OrganizationServiceAreaChanged",
      "DonationPublished",
      "DonationUpdated",
      "DonationPaused",
      "DonationCancelled",
      "DonationExpired",
      "DonationReserved",
      "DonationCompleted",
    ];
    for (const type of types) {
      const isOrg = type.startsWith("Organization") || type.startsWith("Ngo");
      const id = isOrg ? orgId : donId;
      const event = envelope(h, type, id, malformedPayload(type, id));
      const run = isOrg ? consumeOrganizationEvent : consumeDonationEvent;
      await assert.rejects(
        run({ uow: h.uow }, event, CORR),
        EventSchemaInvalidError,
        type,
      );
      assert.equal(await inboxCount(event.eventId), 0, `${type}: no inbox row`);
    }
    assert.equal((await ngoRow(orgId))?.aggregateVersion, 1);
    assert.equal((await ngoRow(orgId))?.verificationStatus, "PENDING");
    assert.equal((await donationRow(donId))?.aggregateVersion, 1);
    assert.equal((await donationRow(donId))?.listingStatus, "PUBLISHED");
  });

  test("an unsupported schemaVersion is schema-invalid", async () => {
    const id = donationId();
    await seedDonation(id, 1);
    const event = envelope(
      h,
      "DonationPaused",
      id,
      validPayload("DonationPaused", id, 2),
      { schemaVersion: 2 },
    );
    await assert.rejects(
      consumeDonationEvent({ uow: h.uow }, event, CORR),
      EventSchemaInvalidError,
    );
  });

  test("EVT-006: the correlation ID passed in is written to the audit row and its AuditEventRecorded outbox row", async () => {
    const id = donationId();
    await seedDonation(id, 1);
    const correlationId = `it-msg-audit-${randomUUID().slice(0, 8)}`;
    const event = envelope(
      h,
      "DonationPaused",
      id,
      validPayload("DonationPaused", id, 2),
      {
        correlationId: "it-msg-envelope-differs",
      },
    );
    await consumeDonationEvent({ uow: h.uow }, event, correlationId);
    const audit = (
      await h.mig.query(
        `SELECT id::text AS id, action, outcome, correlation_id, metadata
           FROM matching.audit_event WHERE resource = $1`,
        [`donation_projection:${id}`],
      )
    ).rows[0];
    assert.equal(audit?.["correlation_id"], correlationId);
    assert.equal(audit?.["action"], "PROJECTION_EVENT_APPLIED");
    assert.equal(audit?.["outcome"], "APPLIED");
    assert.deepEqual(audit?.["metadata"], {
      eventId: event.eventId,
      eventType: "DonationPaused",
      projectionKind: "donation",
      donationId: id,
      aggregateVersion: 2,
    });
    const outbox = (
      await h.mig.query(
        `SELECT event_type, headers, payload FROM matching.outbox WHERE payload->>'aggregateId' = $1`,
        [audit?.["id"]],
      )
    ).rows[0];
    assert.equal(outbox?.["event_type"], "AuditEventRecorded");
    assert.deepEqual(outbox?.["headers"], { correlationId });
    assert.equal(
      (outbox?.["payload"] as { correlationId: string }).correlationId,
      correlationId,
    );
  });
});
