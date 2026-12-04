// Event-contract suite (task 15.2, 15.3 event part): every consumed event type
// resolves to a real registered schema (no fixtures — the provisional-A-02 path is
// obsolete because PL-008 published its schemas), schemas are closed objects with
// privacy-safe field names, and the emitted AuditEventRecorded contract is present.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import { BLOCKED_UNCORRELATED_EVENT_TYPES } from "../../src/modules/impact/application/consumers/consume-impact-event.ts";

const CONSUMED_EVENT_TYPES = [
  "DonationPublished",
  "DonationReserved",
  "RecipientReceiptConfirmed",
  "DonationCompleted",
  "ReservationCancelled",
  "ReservationExpired",
  "DonationCancelled",
  "DonationExpired",
  "OrganizationSuspended",
  "OrganizationReactivated",
  ...BLOCKED_UNCORRELATED_EVENT_TYPES,
] as const;

const eventsDir = join(
  import.meta.dirname,
  "../../../../../libs/contracts/events",
);

test("every consumed event type resolves to a real, closed, privacy-safe schema", () => {
  for (const eventType of CONSUMED_EVENT_TYPES) {
    const schema = JSON.parse(
      readFileSync(join(eventsDir, `${eventType}.v1.schema.json`), "utf8"),
    ) as {
      type?: string;
      additionalProperties?: boolean;
      properties?: Record<string, unknown>;
    };
    assert.equal(schema.type, "object", eventType);
    assert.equal(schema.additionalProperties, false, eventType);
    const propertyNames = Object.keys(schema.properties ?? {});
    assert.ok(propertyNames.length > 0, eventType);
    assert.deepEqual(
      findPrivateData(
        Object.fromEntries(propertyNames.map((name) => [name, "x"])),
      ),
      [],
      eventType,
    );
  }
});

test("the blocked fulfillment events still lack a donation or reservation key", () => {
  // When this test fails, the upstream correlation contract has landed:
  // unblock tasks 5.4/5.5 instead of changing this expectation.
  for (const eventType of BLOCKED_UNCORRELATED_EVENT_TYPES) {
    const schema = JSON.parse(
      readFileSync(join(eventsDir, `${eventType}.v1.schema.json`), "utf8"),
    ) as { properties?: Record<string, unknown> };
    const names = Object.keys(schema.properties ?? {});
    assert.ok(
      !names.includes("donationId") && !names.includes("reservationId"),
      `${eventType} gained a correlation field; unblock 5.4/5.5`,
    );
  }
});

test("the AuditEventRecorded schema this service emits against is registered", () => {
  const schema = JSON.parse(
    readFileSync(join(eventsDir, "AuditEventRecorded.v1.schema.json"), "utf8"),
  ) as { required?: string[] };
  assert.deepEqual(schema.required?.sort(), [
    "action",
    "actor",
    "correlationId",
    "occurredAt",
    "outcome",
    "resource",
  ]);
});
