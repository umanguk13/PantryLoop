// Feature: pl-006-marketplace-matching, Property 6: Duplicate event delivery has no additional effect
// Feature: pl-006-marketplace-matching, Property 7: Schema-invalid events never mutate a projection
//
// **Validates: Requirements FR-005, FR-006**
//
// Runs the real consume use cases against the local PostgreSQL (matching_rt). Few runs per property because
// every run writes to the database.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import fc from "fast-check";
import { consumeDonationEvent } from "../../src/modules/matching/application/consume-donation-event.ts";
import { EventSchemaInvalidError } from "../../src/modules/matching/application/consume-event-common.ts";
import { consumeOrganizationEvent } from "../../src/modules/matching/application/consume-organization-event.ts";
import { createHarness, type Harness } from "../helpers/runtime.ts";
import {
  cleanupConsumerRows,
  donationRecord,
  DONATION_TYPES,
  envelope,
  ngoRecord,
  ORGANIZATION_TYPES,
  validPayload,
} from "../messaging/support.ts";

const NUM_RUNS = 20;
const CORR = "it-msg-property";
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

const isOrganizationType = (type: string): boolean =>
  (ORGANIZATION_TYPES as readonly string[]).includes(type);
const eventType = fc.constantFrom(...ORGANIZATION_TYPES, ...DONATION_TYPES);

/** A stored base row for the aggregate at version 1, so patch events have something to patch. */
async function seed(type: string): Promise<string> {
  if (isOrganizationType(type)) {
    const id = h.newOrganizationId();
    usedIds.push(id);
    await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.upsertIfNewer(ngoRecord(id)),
    );
    return id;
  }
  const id = h.newDonationId();
  usedIds.push(id);
  await h.uow.run((ctx) =>
    ctx.repositories.donationProjections.upsertIfNewer(donationRecord(id)),
  );
  return id;
}

const consume = (type: string, event: ReturnType<typeof envelope>) =>
  isOrganizationType(type)
    ? consumeOrganizationEvent({ uow: h.uow }, event, CORR)
    : consumeDonationEvent({ uow: h.uow }, event, CORR);

const readRow = (type: string, id: string) =>
  isOrganizationType(type)
    ? h.uow.run((ctx) => ctx.repositories.ngoProjections.findById(id))
    : h.uow.run((ctx) => ctx.repositories.donationProjections.findById(id));

const inboxCount = async (eventId: string): Promise<number> =>
  Number(
    (
      await h.mig.query(
        `SELECT count(*)::int AS n FROM matching.inbox WHERE event_id = $1::uuid`,
        [eventId],
      )
    ).rows[0]?.["n"],
  );

describe("event consumption properties", () => {
  test("Property 6: any valid event delivered n times has the effect of one delivery", async () => {
    await fc.assert(
      fc.asyncProperty(
        eventType,
        fc.integer({ min: 2, max: 50 }),
        fc.integer({ min: 2, max: 4 }),
        fc.boolean(),
        async (type, version, deliveries, concurrent) => {
          const id = await seed(type);
          const event = envelope(h, type, id, validPayload(type, id, version));
          const first = await consume(type, event);
          assert.notEqual(first.outcome, "DUPLICATE");
          const afterFirst = await readRow(type, id);

          const replays = Array.from({ length: deliveries - 1 }, () =>
            consume(type, event),
          );
          const results = concurrent
            ? await Promise.all(replays)
            : await replays.reduce<Promise<{ outcome: string }[]>>(
                async (done, next) => [...(await done), await next],
                Promise.resolve([]),
              );
          assert.ok(results.every((result) => result.outcome === "DUPLICATE"));
          assert.deepEqual(await readRow(type, id), afterFirst);
          assert.equal(await inboxCount(event.eventId), 1);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  test("Property 7: a schema-invalid event throws and leaves the projection and the inbox unchanged", async () => {
    const mutation = fc.oneof(
      fc.constant({ kind: "drop-field" as const }),
      fc.constant({ kind: "extra-field" as const }),
      fc.record({
        kind: fc.constant("bad-version" as const),
        value: fc.constantFrom(0, -3, 1.5, "7", null),
      }),
    );
    await fc.assert(
      fc.asyncProperty(
        eventType,
        fc.integer({ min: 2, max: 50 }),
        mutation,
        fc.nat(),
        async (type, version, change, pick) => {
          const id = await seed(type);
          const payload = validPayload(type, id, version);
          if (change.kind === "drop-field") {
            const keys = Object.keys(payload);
            delete payload[keys[pick % keys.length] as string];
          } else if (change.kind === "extra-field") {
            payload["unexpected"] = "x";
          } else {
            payload["aggregateVersion"] = change.value;
          }
          const stored = await readRow(type, id);
          const event = envelope(h, type, id, payload);
          await assert.rejects(consume(type, event), EventSchemaInvalidError);
          assert.deepEqual(await readRow(type, id), stored);
          assert.equal(await inboxCount(event.eventId), 0);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
