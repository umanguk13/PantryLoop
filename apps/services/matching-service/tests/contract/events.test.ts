// PL-006 task 11.3 (EVT-001, EVT-002, EVT-004, EVT-005): event contract tests.
//  1. Every consumed event type (four Organization, seven Donation) has one valid fixture that passes its
//     payload schema and its envelope check, and one invalid fixture that fails the schema and is refused by
//     the real consumer before any database access.
//  2. The only event Matching produces, `AuditEventRecorded`, is written through the real unit of work and
//     transactional outbox against the local Compose PostgreSQL (matching_rt). The stored row is validated
//     against the envelope schema, the payload JSON Schema and the private-data guard.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  findPrivateData,
  hasEventPayloadSchema,
  validateEventEnvelope,
  validateEventPayload,
} from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import { contractPayloadRegistry } from "../../src/composition.ts";
import {
  DEFAULT_DONATION_EVENT_BINDINGS,
  DEFAULT_ORGANIZATION_EVENT_BINDINGS,
} from "../../src/config/config.ts";
import { consumeDonationEvent } from "../../src/modules/matching/application/consume-donation-event.ts";
import { EventSchemaInvalidError } from "../../src/modules/matching/application/consume-event-common.ts";
import {
  consumeOrganizationEvent,
  ORGANIZATION_EVENT_TYPES,
} from "../../src/modules/matching/application/consume-organization-event.ts";
import {
  DONATION_EVENT_TYPES,
  validateDonationEventPayload,
  type DonationEventType,
} from "../../src/modules/matching/infrastructure/adapters/donation-event-mapper.ts";
import { createMatchingRuntime } from "../../src/modules/matching/infrastructure/prisma/runtime.ts";
import type { MatchingUnitOfWork } from "../../src/modules/matching/infrastructure/prisma/repositories.ts";
import { database, host, port } from "../helpers/db.ts";
import {
  TEST_RESOURCE_PREFIX,
  createHarness,
  type Harness,
} from "../helpers/runtime.ts";
import {
  envelope,
  malformedPayload,
  validPayload,
} from "../messaging/support.ts";

/** A unit of work that must never be reached: schema-invalid events are refused before the database. */
const unreachableUow = {
  run: () => {
    throw new Error("the consumer reached the database");
  },
} as unknown as MatchingUnitOfWork;

const CORRELATION = "it-contract-events";
const idOnlyHarness = { newEventId: (): string => randomUUID() };

describe("consumed events: one valid and one invalid fixture each (EVT-001, EVT-002)", () => {
  test("the consumed types equal the queue bindings of the design", () => {
    assert.deepEqual(
      [...ORGANIZATION_EVENT_TYPES],
      [...DEFAULT_ORGANIZATION_EVENT_BINDINGS],
    );
    assert.deepEqual(
      [...DONATION_EVENT_TYPES],
      [...DEFAULT_DONATION_EVENT_BINDINGS],
    );
  });

  for (const type of [...ORGANIZATION_EVENT_TYPES, ...DONATION_EVENT_TYPES]) {
    test(`${type}: valid fixture passes, invalid fixture fails and is refused by the consumer`, async () => {
      const id = randomUUID();
      const valid = envelope(
        idOnlyHarness,
        type,
        id,
        validPayload(type, id, 3),
      );
      const invalid = envelope(
        idOnlyHarness,
        type,
        id,
        malformedPayload(type, id),
      );

      // The envelope of both is well formed: only the payload differs.
      assert.deepEqual(validateEventEnvelope(valid), { valid: true });
      assert.deepEqual(validateEventEnvelope(invalid), { valid: true });
      assert.deepEqual(findPrivateData(valid.payload), []);

      const isDonation = (DONATION_EVENT_TYPES as readonly string[]).includes(
        type,
      );
      const check = (payload: unknown) =>
        isDonation
          ? validateDonationEventPayload(type as DonationEventType, 1, payload)
          : validateEventPayload(type, 1, payload);
      assert.deepEqual(check(valid.payload), { valid: true });
      const rejected = check(invalid.payload);
      assert.equal(rejected.valid, false);
      if (!rejected.valid) {
        assert.ok(rejected.errors.length > 0);
        // Validator messages name pointers and rules, never a submitted value.
        assert.ok(!rejected.errors.join(" ").includes("not-a-number"));
      }

      // The real consumer refuses the invalid event before it touches the database.
      const consume = isDonation
        ? consumeDonationEvent
        : consumeOrganizationEvent;
      await assert.rejects(
        () => consume({ uow: unreachableUow }, invalid, CORRELATION),
        (error: unknown) =>
          error instanceof EventSchemaInvalidError && error.eventType === type,
      );
    });
  }

  test("an unsupported schemaVersion is refused for every consumed type", () => {
    for (const type of DONATION_EVENT_TYPES) {
      const id = randomUUID();
      assert.equal(
        validateDonationEventPayload(type, 99, validPayload(type, id, 1)).valid,
        false,
        type,
      );
    }
    for (const type of ORGANIZATION_EVENT_TYPES) {
      const id = randomUUID();
      assert.equal(
        validateEventPayload(type, 99, validPayload(type, id, 1)).valid,
        false,
        type,
      );
    }
  });

  test("a payload that is not an object fails for every consumed type", () => {
    for (const type of [...ORGANIZATION_EVENT_TYPES, ...DONATION_EVENT_TYPES]) {
      const isDonation = (DONATION_EVENT_TYPES as readonly string[]).includes(
        type,
      );
      const result = isDonation
        ? validateDonationEventPayload(type as DonationEventType, 1, "text")
        : validateEventPayload(type, 1, "text");
      assert.equal(result.valid, false, type);
    }
  });
});

describe("produced event: AuditEventRecorded (EVT-004, EVT-005)", () => {
  let h: Harness;
  let uow: MatchingUnitOfWork;
  let disconnect: () => Promise<void>;
  const resources: string[] = [];

  before(async () => {
    h = await createHarness();
    const password =
      process.env["MATCHING_RT_PASSWORD"] ?? "local-dev-only-rt-change-me";
    const runtime = createMatchingRuntime({
      databaseUrl: `postgresql://matching_rt:${encodeURIComponent(password)}@${host}:${String(port)}/${database}?schema=matching`,
      schemas: contractPayloadRegistry(),
    });
    uow = runtime.unitOfWork;
    disconnect = () => runtime.prisma.$disconnect();
  });

  after(async () => {
    try {
      await disconnect();
    } finally {
      if (h !== undefined) await h.cleanup();
    }
  });

  test("a registered payload schema exists for AuditEventRecorded", () => {
    assert.equal(hasEventPayloadSchema("AuditEventRecorded", 1), true);
  });

  test("every audited action stores an event that passes envelope, payload schema and the private-data guard", async () => {
    const actions = [
      {
        action: "POLICY_VERSION_CREATED",
        metadata: { policyVersionId: randomUUID() },
      },
      {
        action: "POLICY_VERSION_ACTIVATED",
        metadata: {
          policyVersionId: randomUUID(),
          previousPolicyVersionId: randomUUID(),
        },
      },
      {
        action: "PROJECTION_REBUILD_REQUESTED",
        metadata: { projectionKind: "donation" },
      },
      {
        action: "PROJECTION_REBUILD_COMPLETED",
        metadata: { projectionKind: "organization", rowCount: 4 },
      },
      {
        action: "PROJECTION_EVENT_APPLIED",
        metadata: {
          eventId: randomUUID(),
          eventType: "DonationPublished",
          projectionKind: "donation",
          donationId: randomUUID(),
          aggregateVersion: 2,
        },
      },
      {
        action: "ACCESS_DENIED",
        metadata: { resourceType: "policy", reasonCode: "NOT_ADMIN" },
      },
    ];
    for (const entry of actions) {
      const resource = `${TEST_RESOURCE_PREFIX}contract:${randomUUID()}`;
      resources.push(resource);
      await uow.run((ctx) =>
        ctx.audit.record({
          actor: `${TEST_RESOURCE_PREFIX}contract-actor`,
          action: entry.action,
          resource,
          outcome: "SUCCESS",
          correlationId: CORRELATION,
          metadata: entry.metadata,
        }),
      );
      const rows = await h.mig.query(
        `SELECT o.payload FROM matching.outbox o
           JOIN matching.audit_event a ON a.id::text = o.payload->>'aggregateId'
          WHERE a.resource = $1`,
        [resource],
      );
      assert.equal(rows.rowCount, 1, entry.action);
      const stored = rows.rows[0]?.["payload"] as EventEnvelope;
      assert.deepEqual(validateEventEnvelope(stored), { valid: true });
      assert.equal(stored.eventType, "AuditEventRecorded");
      assert.equal(stored.producer, "matching-service");
      assert.equal(stored.correlationId, CORRELATION);
      assert.deepEqual(
        validateEventPayload(
          stored.eventType,
          stored.schemaVersion,
          stored.payload,
        ),
        { valid: true },
        entry.action,
      );
      assert.deepEqual(findPrivateData(stored), [], entry.action);
    }
  });

  test("an invalid AuditEventRecorded payload is refused by the outbox writer and nothing is stored", async () => {
    const bad = { audited: "not-an-audit-payload" };
    assert.equal(
      validateEventPayload("AuditEventRecorded", 1, bad).valid,
      false,
    );
    const eventId = h.newEventId();
    await assert.rejects(
      () =>
        uow.run((ctx) =>
          ctx.outbox.add({
            eventId,
            eventType: "AuditEventRecorded",
            schemaVersion: 1,
            occurredAt: "2026-12-01T10:00:00.000Z",
            correlationId: CORRELATION,
            causationId: null,
            producer: "matching-service",
            aggregateId: randomUUID(),
            payload: bad,
          }),
        ),
      (error: unknown) =>
        (error as { code?: string }).code === "EVENT_PAYLOAD_INVALID",
    );
    const stored = await h.mig.query(
      "SELECT 1 FROM matching.outbox WHERE event_id = $1::uuid",
      [eventId],
    );
    assert.equal(stored.rowCount, 0);
  });
});
