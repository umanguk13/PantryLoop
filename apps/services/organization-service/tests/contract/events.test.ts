import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { findPrivateData, validateEventEnvelope } from "@pantryloop/contracts";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv/dist/2020.js";
import * as ev from "../../src/messaging/events.ts";
import { SKIP_REASON } from "../integration/db.ts";
import {
  runScenario,
  startContractApp,
  type ContractApp,
  type ScenarioResult,
} from "../support/contract-app.ts";

// PL-003 task 14.3, AC-036 (EVT-004, EVT-005). Events written to the outbox by the real use cases
// (driven through the composed HTTP app) validate against libs/contracts/events/<Type>.v1.schema.json,
// against the event envelope, and carry no private data. The builders alone are covered by
// tests/events.test.ts. This file checks what the service actually emits.

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const ajv = new Ajv2020({ allErrors: true, strict: true });
const validators = new Map<string, ValidateFunction>(
  ev.ORGANIZATION_EVENT_TYPES.map((type) => [
    type,
    ajv.compile(
      JSON.parse(
        readFileSync(resolve(repoRoot, ev.eventSchemaPath(type)), "utf8"),
      ) as object,
    ),
  ]),
);

interface StoredEvent {
  eventId: string;
  eventType: string;
  schemaVersion: number;
  correlationId: string;
  producer: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

describe(
  "emitted events match their JSON Schemas",
  { skip: SKIP_REASON },
  () => {
    let c: ContractApp;
    let result: ScenarioResult;
    let rows: Array<{ event_type: string; payload: StoredEvent }> = [];

    before(async () => {
      c = await startContractApp();
      result = await runScenario(c);
      const patterns = c.actors.map((a) => `%${a}%`);
      const res = await c.h.admin.query(
        "SELECT event_type, payload FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[]) OR payload->'payload'->>'actor' LIKE ANY($2::text[]) ORDER BY created_at",
        [c.h.orgIds, patterns],
      );
      rows = res.rows as typeof rows;
    });

    after(async () => {
      await c?.close();
    });

    test("the scenario emitted every one of the eleven event types", () => {
      const types = new Set(rows.map((r) => r.event_type));
      assert.deepEqual(
        [...types].sort(),
        [...ev.ORGANIZATION_EVENT_TYPES].sort(),
      );
    });

    test("every emitted payload validates against the schema of its event type", () => {
      assert.ok(rows.length >= ev.ORGANIZATION_EVENT_TYPES.length);
      for (const row of rows) {
        const validate = validators.get(row.event_type);
        assert.ok(validate, `no schema for ${row.event_type}`);
        assert.equal(
          validate(row.payload.payload),
          true,
          `${row.event_type}: ${JSON.stringify(validate.errors)} ${JSON.stringify(row.payload.payload)}`,
        );
      }
    });

    test("every emitted event is a valid envelope from organization-service", () => {
      for (const row of rows) {
        const stored = row.payload;
        assert.deepEqual(
          validateEventEnvelope(stored),
          { valid: true },
          row.event_type,
        );
        assert.equal(stored.eventType, row.event_type);
        assert.equal(stored.producer, "organization-service");
        assert.equal(stored.schemaVersion, ev.EVENT_SCHEMA_VERSION);
      }
    });

    test("the request correlation ID is carried into every emitted event (EVT-006)", () => {
      for (const row of rows) {
        assert.equal(
          row.payload.correlationId,
          `contract-${c.h.tag}`,
          row.event_type,
        );
      }
    });

    test("no emitted event contains private data (EVT-005)", () => {
      for (const row of rows) {
        assert.deepEqual(
          findPrivateData(row.payload),
          [],
          `${row.event_type} envelope`,
        );
        assert.deepEqual(
          findPrivateData(row.payload.payload),
          [],
          `${row.event_type} payload`,
        );
      }
    });

    test("known private values from the scenario never appear in any event", () => {
      const text = JSON.stringify(rows.map((r) => r.payload));
      for (const secret of [
        "Contract test reason",
        "@example.org",
        "+9112345678",
        "Test Road",
        `Legal ${c.h.tag}`,
        "client-name.pdf",
      ]) {
        assert.equal(text.includes(secret), false, `event contains ${secret}`);
      }
    });

    test("verification and status events name the right aggregates", () => {
      const byType = (type: string) =>
        rows.filter((r) => r.event_type === type);
      assert.equal(
        byType("OrganizationVerified")[0]?.payload.aggregateId,
        result.orgA,
      );
      assert.equal(
        byType("OrganizationRejected")[0]?.payload.aggregateId,
        result.orgB,
      );
      assert.equal(byType("OrganizationSuspended").length, 1);
      assert.equal(byType("OrganizationReactivated").length, 1);
      const actions = byType("MembershipChanged").map(
        (r) => r.payload.payload["action"],
      );
      for (const action of ["ADDED", "ROLE_CHANGED", "REMOVED", "LEFT"]) {
        assert.ok(actions.includes(action), `MembershipChanged ${action}`);
      }
    });
  },
);
