import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findPrivateData, validateEventEnvelope } from "@pantryloop/contracts";
import { Ajv2020 } from "ajv/dist/2020.js";
import * as ev from "../src/messaging/events.ts";

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const ajv = new Ajv2020({ allErrors: true, strict: true });
const validators = new Map(
  ev.ORGANIZATION_EVENT_TYPES.map((t) => [
    t,
    ajv.compile(
      JSON.parse(
        readFileSync(resolve(repoRoot, ev.eventSchemaPath(t)), "utf8"),
      ) as object,
    ),
  ]),
);

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const CASE = "33333333-3333-4333-8333-333333333333";
const AREA = "44444444-4444-4444-8444-444444444444";
const ctx: ev.EventContext = {
  eventId: "55555555-5555-4555-8555-555555555555",
  occurredAt: "2025-01-01T10:00:00.000Z",
  correlationId: "corr-123",
  causationId: null,
};

const built = [
  ev.buildOrganizationRegistered(ctx, {
    organizationId: ORG,
    organizationType: "NGO",
    aggregateVersion: 1,
    registeredByUserId: USER,
  }),
  ev.buildOrganizationPublicProfileChanged(ctx, {
    organizationId: ORG,
    aggregateVersion: 2,
    displayName: "Helping Hands",
  }),
  ev.buildOrganizationVerified(ctx, {
    organizationId: ORG,
    aggregateVersion: 3,
  }),
  ev.buildOrganizationRejected(ctx, {
    organizationId: ORG,
    aggregateVersion: 3,
    verificationCaseId: CASE,
  }),
  ev.buildOrganizationSuspended(ctx, {
    organizationId: ORG,
    aggregateVersion: 4,
    previousStatus: "VERIFIED",
  }),
  ev.buildOrganizationReactivated(ctx, {
    organizationId: ORG,
    aggregateVersion: 5,
    restoredStatus: "VERIFIED",
  }),
  ev.buildVerificationSubmitted(ctx, {
    organizationId: ORG,
    verificationCaseId: CASE,
    aggregateVersion: 2,
    attemptNumber: 2,
  }),
  ev.buildNgoCapabilitiesChanged(ctx, {
    organizationId: ORG,
    aggregateVersion: 6,
    capabilityVersion: 2,
    codes: ["COLD_STORAGE", "HOT_MEALS"],
  }),
  ev.buildOrganizationServiceAreaChanged(ctx, {
    organizationId: ORG,
    aggregateVersion: 7,
    activeServiceAreaIds: [AREA],
  }),
  ev.buildMembershipChanged(ctx, {
    organizationId: ORG,
    userId: USER,
    role: "NGO_ADMIN",
    action: "ROLE_CHANGED",
  }),
  ev.buildAuditEventRecorded(ctx, {
    actor: `user:${USER}`,
    action: "organization.verify",
    resource: `organization:${ORG}`,
    outcome: "SUCCESS",
    occurredAt: ctx.occurredAt,
    correlationId: ctx.correlationId,
  }),
];

test("one builder per EVT-003 event, all eleven covered", () => {
  assert.deepEqual(
    built.map((e) => e.eventType).sort(),
    [...ev.ORGANIZATION_EVENT_TYPES].sort(),
  );
});

for (const event of built) {
  test(`${event.eventType}: payload matches its schema, envelope valid, no private data`, () => {
    const validate = validators.get(
      event.eventType as ev.OrganizationEventType,
    );
    assert.ok(validate, "schema registered");
    assert.equal(
      validate(event.payload),
      true,
      JSON.stringify(validate.errors),
    );
    assert.deepEqual(findPrivateData(event.payload), []);
    assert.deepEqual(validateEventEnvelope(event), { valid: true });
    assert.equal(event.producer, "organization-service");
    assert.equal(event.schemaVersion, 1);
    assert.equal(event.correlationId, ctx.correlationId);
  });
}

test("schemas reject extra fields such as a decision reason", () => {
  const validate = validators.get("OrganizationRejected");
  assert.ok(validate);
  assert.equal(
    validate({
      organizationId: ORG,
      aggregateVersion: 3,
      verificationCaseId: CASE,
      decisionReason: "x",
    }),
    false,
  );
});
