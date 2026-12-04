// Event-contract suite (task 11.3, partial). Confirms every consumed event type of the
// PL-009 inventory resolves to a real registered schema (no fixture copies) and that
// no consumed payload contract carries a forbidden field name (PRV-005). The
// dead-letter-per-event part of task 11.3 stays blocked with consumers 7.2-7.4.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";

const CONSUMED_EVENT_TYPES = [
  "OrganizationVerified",
  "OrganizationRejected",
  "OrganizationSuspended",
  "OrganizationReactivated",
  "MembershipChanged",
  "DonationPublished",
  "DonationPaused",
  "DonationCancelled",
  "ReservationRejectedByDonation",
  "DonationReserved",
  "ReservationAccepted",
  "ReservationExpired",
  "ReservationCancelled",
  "PickupDetailsAuthorized",
] as const;

const eventsDir = join(
  import.meta.dirname,
  "../../../../../libs/contracts/events",
);

test("every consumed event type resolves to a real, closed, privacy-safe schema", () => {
  for (const eventType of CONSUMED_EVENT_TYPES) {
    const raw = readFileSync(
      join(eventsDir, `${eventType}.v1.schema.json`),
      "utf8",
    );
    const schema = JSON.parse(raw) as {
      type?: string;
      additionalProperties?: boolean;
      properties?: Record<string, unknown>;
    };
    assert.equal(schema.type, "object", eventType);
    assert.equal(schema.additionalProperties, false, eventType);
    const propertyNames = Object.keys(schema.properties ?? {});
    assert.ok(propertyNames.length > 0, eventType);
    // PRV-005: no consumed field name is on the private-data guard's list.
    assert.deepEqual(
      findPrivateData(
        Object.fromEntries(propertyNames.map((name) => [name, "x"])),
      ),
      [],
      eventType,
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
