// PL-004 task 16.3 (AC-029; EVT-004, EVT-005): every produced event type is emitted through the real use cases
// against the local Compose PostgreSQL (donation_rt). The rows the transactional outbox stored are then
// validated against the event envelope schema, the per-event JSON Schema and the private-data guard.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  findPrivateData,
  validateEventEnvelope,
  validateEventPayload,
} from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import { PRODUCED_EVENT_TYPES } from "../../src/messaging/events.ts";
import { cancelDonation } from "../../src/modules/donation/application/cancel-donation.ts";
import { consumeDonationReserved } from "../../src/modules/donation/application/consume-donation-reserved.ts";
import type { CreateDonationActor } from "../../src/modules/donation/application/create-donation.ts";
import { editDonation } from "../../src/modules/donation/application/edit-donation.ts";
import { pauseDonation } from "../../src/modules/donation/application/pause-donation.ts";
import { placeHold } from "../../src/modules/donation/application/place-hold.ts";
import { publishDonation } from "../../src/modules/donation/application/publish-donation.ts";
import { releaseHold } from "../../src/modules/donation/application/release-hold.ts";
import { resumeDonation } from "../../src/modules/donation/application/resume-donation.ts";
import { runExpirationSweep } from "../../src/modules/donation/application/run-expiration-sweep.ts";
import { createTenantScope } from "../../src/modules/donation/domain/tenant-scope.ts";
import type { DonationPolicyConfig } from "../../src/modules/donation/infrastructure/policy/policy-config.ts";
import { CONSUMED_EVENT_FIXTURES } from "../fixtures/consumed-events.ts";
import { createHarness, type Harness } from "../integration/runtime.ts";

const USER = "00000000-0000-4000-8000-0000000016b1";
const ADMIN = "00000000-0000-4000-8000-0000000016b2";
const DECLARATION = "decl-events-1";
const policy: DonationPolicyConfig = {
  categoryCatalog: new Set(["COOKED"]),
  declarationPolicyVersion: DECLARATION,
};

let h: Harness;
let org: string;
let actor: CreateDonationActor;
const donationIds: string[] = [];
const eventIds: string[] = [];
let emitted: StoredEvent[] = [];

interface StoredEvent {
  readonly eventType: string;
  readonly envelope: EventEnvelope;
}

before(async () => {
  h = await createHarness();
  org = h.newOrganization();
  actor = {
    scope: createTenantScope({ organizationId: org, userId: USER }),
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  };
});

after(async () => {
  if (h === undefined) return;
  try {
    const resources = donationIds.map((id) => `donation:${id}`);
    await h.mig.query(
      `DELETE FROM donation.outbox WHERE payload->>'aggregateId' = ANY($1::text[])
         OR payload->>'aggregateId' IN
            (SELECT id::text FROM donation.audit_event WHERE resource = ANY($2::text[]))`,
      [donationIds, resources],
    );
    await h.mig.query(
      `DELETE FROM donation.audit_event WHERE resource = ANY($1::text[])`,
      [resources],
    );
    await h.mig.query(
      `DELETE FROM donation.inbox WHERE event_id = ANY($1::uuid[])`,
      [eventIds],
    );
  } finally {
    await h.cleanup();
  }
});

async function seed(
  o: {
    listing?: "DRAFT" | "PUBLISHED";
    deadline?: string;
    version?: number;
  } = {},
): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  const listing = o.listing ?? "DRAFT";
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, published_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, 'AVAILABLE', $4, 'Dal', 'COOKED', 12.5, 'kg', $5, $6, $7, $8, $9, now())`,
    [
      id,
      org,
      listing,
      o.version ?? 1,
      listing === "DRAFT" ? null : 12.5,
      listing === "DRAFT" ? null : "kg",
      o.deadline ?? "2099-03-01T00:00:00Z",
      listing === "DRAFT" ? null : "2030-01-01T00:00:00Z",
      USER,
    ],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng)
     VALUES ($1::uuid, 'Synthetic Address 1', 23.02, 72.57)`,
    [id],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_public (donation_id, approx_lat, approx_lng)
     VALUES ($1::uuid, 23.0, 72.5)`,
    [id],
  );
  if (listing === "PUBLISHED") {
    await h.mig.query(
      `INSERT INTO donation.donor_declaration (donation_id, user_id, declaration_policy_version, donation_version)
       VALUES ($1::uuid, $2, $3, $4)`,
      [id, USER, DECLARATION, o.version ?? 1],
    );
  }
  return id;
}

const versionOf = async (id: string): Promise<number> =>
  Number(
    (
      (
        await h.mig.query(
          `SELECT aggregate_version AS v FROM donation.donation WHERE id = $1::uuid`,
          [id],
        )
      ).rows as { v: number }[]
    )[0]?.v,
  );

async function loadEmitted(): Promise<StoredEvent[]> {
  const rows = await h.mig.query(
    `SELECT event_type, payload FROM donation.outbox
      WHERE payload->>'aggregateId' = ANY($1::text[])
         OR payload->>'aggregateId' IN
            (SELECT id::text FROM donation.audit_event WHERE resource = ANY($2::text[]))`,
    [donationIds, donationIds.map((id) => `donation:${id}`)],
  );
  return (rows.rows as { event_type: string; payload: EventEnvelope }[]).map(
    (r) => ({ eventType: r.event_type, envelope: r.payload }),
  );
}

describe("every produced event validates (EVT-004, EVT-005, AC-029)", () => {
  before(async () => {
    const correlationId = "corr-contract-events";
    const clock = { now: () => new Date() };

    // DonationPublished, DonationUpdated, DonationPaused (donor), resume, DonationPaused (hold), DonationCancelled.
    const id = await seed();
    await publishDonation(
      { uow: h.uow, policy, ...clock },
      {
        actor,
        donationId: id,
        input: { expectedVersion: 1, declarationPolicyVersion: DECLARATION },
        correlationId,
      },
    );
    await editDonation(
      { uow: h.uow, policy, ...clock },
      {
        actor,
        donationId: id,
        input: {
          expectedVersion: await versionOf(id),
          fields: { description: "Freshly cooked", quantity: 8 },
          declarationPolicyVersion: DECLARATION,
        },
        correlationId,
      },
    );
    await pauseDonation(
      { uow: h.uow, ...clock },
      {
        actor,
        donationId: id,
        input: { expectedVersion: await versionOf(id) },
        correlationId,
      },
    );
    await resumeDonation(
      { uow: h.uow, policy, ...clock },
      {
        actor,
        donationId: id,
        input: { expectedVersion: await versionOf(id) },
        correlationId,
      },
    );
    await placeHold(
      { uow: h.uow, ...clock },
      {
        adminUserId: ADMIN,
        donationId: id,
        reasonCode: "MODERATION_CHECK",
        correlationId,
      },
    );
    await releaseHold(
      { uow: h.uow, ...clock },
      {
        adminUserId: ADMIN,
        donationId: id,
        holdKind: "ADMIN_MODERATION",
        correlationId,
      },
    );
    await cancelDonation(
      { uow: h.uow, ...clock },
      {
        actor,
        donationId: id,
        input: {
          expectedVersion: await versionOf(id),
          reasonCode: "DONOR_CANCELLED",
        },
        correlationId,
      },
    );

    // DonationExpired through the sweeper, limited to this organization.
    await seed({
      listing: "PUBLISHED",
      deadline: "2020-01-01T00:00:00Z",
      version: 2,
    });
    const swept = await runExpirationSweep({
      uow: h.uow,
      donorOrganizationId: org,
    });
    assert.equal(swept.expiredIds.length, 1);

    // ReservationRejectedByDonation through the consumer: the validated version is stale.
    const reservable = await seed({ listing: "PUBLISHED", version: 3 });
    const eventId = randomUUID();
    eventIds.push(eventId);
    const result = await consumeDonationReserved(
      { uow: h.uow },
      {
        ...CONSUMED_EVENT_FIXTURES.DonationReserved,
        eventId,
        correlationId,
        payload: {
          donationId: reservable,
          reservationId: randomUUID(),
          validatedDonationVersion: 99,
        },
      },
    );
    assert.equal(result.outcome, "REJECTED");

    emitted = await loadEmitted();
  });

  test("at least one event of every produced type, plus AuditEventRecorded, was emitted", () => {
    const types = new Set(emitted.map((e) => e.eventType));
    for (const type of [...PRODUCED_EVENT_TYPES, "AuditEventRecorded"])
      assert.ok(types.has(type), `${type} was not emitted`);
    // No event type outside the documented set leaves the service.
    const allowed = new Set<string>([
      ...PRODUCED_EVENT_TYPES,
      "AuditEventRecorded",
    ]);
    for (const e of emitted)
      assert.ok(
        allowed.has(e.eventType),
        `unexpected event type ${e.eventType}`,
      );
  });

  test("both DonationPaused variants were emitted (donor pause and hold)", () => {
    const kinds = new Set(
      emitted
        .filter((e) => e.eventType === "DonationPaused")
        .map((e) => e.envelope.payload["pauseKind"]),
    );
    assert.deepEqual([...kinds].sort(), ["DONOR", "HOLD"]);
  });

  test("every stored event passes the envelope schema, its payload schema and the private-data guard", () => {
    assert.ok(emitted.length > 0);
    for (const { eventType, envelope } of emitted) {
      const label = `${eventType} ${envelope.eventId}`;
      assert.equal(envelope.eventType, eventType, label);
      assert.equal(envelope.producer, "donation-service", label);
      assert.deepEqual(validateEventEnvelope(envelope), { valid: true }, label);
      assert.deepEqual(findPrivateData(envelope.payload), [], label);
      assert.equal(findPrivateData(envelope).length, 0, `${label} (envelope)`);
      if (eventType !== "AuditEventRecorded") {
        assert.deepEqual(
          validateEventPayload(
            eventType,
            envelope.schemaVersion,
            envelope.payload,
          ),
          { valid: true },
          label,
        );
      }
    }
  });

  test("AuditEventRecorded carries the audit row fields and no metadata", () => {
    const audits = emitted.filter((e) => e.eventType === "AuditEventRecorded");
    assert.ok(audits.length > 0);
    for (const { envelope } of audits) {
      assert.deepEqual(Object.keys(envelope.payload).sort(), [
        "action",
        "actor",
        "correlationId",
        "occurredAt",
        "outcome",
        "resource",
      ]);
      assert.equal(envelope.causationId, null);
    }
  });
});
