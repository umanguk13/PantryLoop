import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  consumeDonationRejected,
  InvalidConsumedEventError,
  type DonationRejectedRepositories,
} from "../src/modules/reservation/application/consume-donation-rejected.ts";
import {
  consumeDonationProjection,
  type DonationProjectionRepositories,
} from "../src/modules/reservation/application/consume-donation-projection.ts";
import {
  UnitOfWork,
  type AuditEntry,
  type TransactionalClient,
} from "../src/modules/reservation/infrastructure/prisma/unit-of-work.ts";
import type { NewStatusHistory } from "../src/modules/reservation/infrastructure/prisma/status-history.repository.ts";

const RES_ID = "11111111-1111-4111-8111-111111111111";
const DON_ID = "22222222-2222-4222-8222-222222222222";

interface World {
  inbox: Set<string>;
  statuses: Map<string, string>;
  history: NewStatusHistory[];
  audits: AuditEntry[];
  outbox: unknown[];
  versions: Map<string, number>;
}

function newWorld(status = "RESERVED"): World {
  return {
    inbox: new Set(),
    statuses: new Map([[RES_ID, status]]),
    history: [],
    audits: [],
    outbox: [],
    versions: new Map(),
  };
}

/** Real unit of work over fakes. A thrown error discards writes made in that attempt. */
function build(
  world: World,
): UnitOfWork<
  DonationRejectedRepositories & DonationProjectionRepositories,
  null
> {
  const client: TransactionalClient<null> = {
    $transaction: async <T>(work: (tx: null) => Promise<T>): Promise<T> => {
      const snapshot = {
        inbox: new Set(world.inbox),
        statuses: new Map(world.statuses),
        history: [...world.history],
        audits: [...world.audits],
        versions: new Map(world.versions),
      };
      try {
        return await work(null);
      } catch (error) {
        Object.assign(world, snapshot);
        throw error;
      }
    },
  };
  return new UnitOfWork({
    client,
    factories: {
      repositories: () => ({
        inbox: {
          tryRecord: (eventId, consumer) => {
            const key = `${eventId}|${consumer}`;
            if (world.inbox.has(key)) return Promise.resolve(false);
            world.inbox.add(key);
            return Promise.resolve(true);
          },
        },
        reservations: {
          reject: (_access, id) => {
            if (world.statuses.get(id) !== "RESERVED") {
              return Promise.resolve(0);
            }
            world.statuses.set(id, "REJECTED");
            return Promise.resolve(1);
          },
        },
        statusHistory: {
          append: (_access, _id, entry) => {
            world.history.push(entry);
            return Promise.resolve({} as never);
          },
        },
        checkpoints: {
          getVersion: (id) => Promise.resolve(world.versions.get(id) ?? null),
          saveVersion: (id, v) => {
            world.versions.set(id, v);
            return Promise.resolve();
          },
        },
      }),
      audit: () => ({
        record: (entry) => {
          world.audits.push(entry);
          return Promise.resolve();
        },
      }),
      outbox: () => ({
        add: (event) => {
          world.outbox.push(event);
          return Promise.resolve();
        },
      }),
    },
  });
}

function envelope(
  eventType: string,
  eventId: string,
  aggregateId: string,
  payload: Record<string, unknown>,
): EventEnvelope {
  return {
    eventId,
    eventType,
    schemaVersion: 1,
    occurredAt: "2026-11-26T00:00:00.000Z",
    correlationId: "corr-1",
    causationId: null,
    producer: "donation-service",
    aggregateId,
    payload,
  };
}

const rejected = (eventId: string, reason = "DONATION_UNAVAILABLE") =>
  envelope("ReservationRejectedByDonation", eventId, DON_ID, {
    reservationId: RES_ID,
    reason,
  });

const projection = (eventType: string, eventId: string, version: number) =>
  envelope(eventType, eventId, DON_ID, { aggregateVersion: version });

describe("consumeDonationRejected", () => {
  it("moves RESERVED to REJECTED with history, audit and no domain outbox event", async () => {
    const world = newWorld();
    const outcome = await consumeDonationRejected(build(world), rejected("e1"));
    assert.equal(outcome, "APPLIED");
    assert.equal(world.statuses.get(RES_ID), "REJECTED");
    assert.deepEqual(world.history, [
      {
        fromStatus: "RESERVED",
        toStatus: "REJECTED",
        actor: "system:donation-service",
        reason: "DONATION_UNAVAILABLE",
      },
    ]);
    assert.equal(world.audits.length, 1);
    assert.equal(world.audits[0]?.action, "reservation.reject");
    assert.equal(world.outbox.length, 0);
    assert.equal(world.inbox.size, 1);
  });

  it("replaying the same eventId has no second effect", async () => {
    const world = newWorld();
    const uow = build(world);
    await consumeDonationRejected(uow, rejected("e1"));
    const outcome = await consumeDonationRejected(uow, rejected("e1"));
    assert.equal(outcome, "DUPLICATE");
    assert.equal(world.history.length, 1);
    assert.equal(world.audits.length, 1);
  });

  it("Property 11: any replay count for one eventId produces one effect", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.integer({ min: 2, max: 12 }),
        async (eventId, count) => {
          const world = newWorld();
          const uow = build(world);
          const outcomes: string[] = [];
          for (let attempt = 0; attempt < count; attempt += 1) {
            outcomes.push(
              await consumeDonationRejected(uow, rejected(eventId)),
            );
          }
          assert.equal(outcomes[0], "APPLIED");
          assert.ok(
            outcomes.slice(1).every((outcome) => outcome === "DUPLICATE"),
          );
          assert.equal(world.inbox.size, 1);
          assert.equal(world.history.length, 1);
          assert.equal(world.audits.length, 1);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("leaves a non-RESERVED reservation unchanged but records the inbox", async () => {
    const world = newWorld("CANCELLED");
    const outcome = await consumeDonationRejected(build(world), rejected("e1"));
    assert.equal(outcome, "NO_EFFECT");
    assert.equal(world.statuses.get(RES_ID), "CANCELLED");
    assert.equal(world.history.length, 0);
    assert.equal(world.audits.length, 0);
    assert.equal(world.inbox.size, 1);
  });

  it("rolls the inbox back when the effect fails, so a retry applies it", async () => {
    const world = newWorld();
    const uow = build(world);
    world.audits.push = () => {
      throw new Error("audit down");
    };
    await assert.rejects(consumeDonationRejected(uow, rejected("e1")));
    assert.equal(world.inbox.size, 0);
    assert.equal(world.statuses.get(RES_ID), "RESERVED");
  });

  it("throws on a malformed payload or wrong type", async () => {
    const uow = build(newWorld());
    await assert.rejects(
      consumeDonationRejected(
        uow,
        envelope("ReservationRejectedByDonation", "e1", DON_ID, {
          reservationId: "nope",
          reason: "x",
        }),
      ),
      InvalidConsumedEventError,
    );
    await assert.rejects(
      consumeDonationRejected(uow, projection("DonationUpdated", "e2", 1)),
      InvalidConsumedEventError,
    );
  });
});

describe("consumeDonationProjection", () => {
  it("stores the version and never touches reservation state", async () => {
    const world = newWorld("ACCEPTED");
    const outcome = await consumeDonationProjection(
      build(world),
      projection("DonationCancelled", "e1", 3),
    );
    assert.equal(outcome, "APPLIED");
    assert.equal(world.versions.get(DON_ID), 3);
    assert.equal(world.statuses.get(RES_ID), "ACCEPTED");
    assert.equal(world.history.length, 0);
    assert.equal(world.audits.length, 0);
    assert.equal(world.outbox.length, 0);
  });

  it("discards stale and equal versions, even when applied out of order", async () => {
    const world = newWorld();
    const uow = build(world);
    await consumeDonationProjection(
      uow,
      projection("DonationExpired", "e2", 5),
    );
    const older = await consumeDonationProjection(
      uow,
      projection("DonationUpdated", "e1", 4),
    );
    const equal = await consumeDonationProjection(
      uow,
      projection("DonationUpdated", "e3", 5),
    );
    assert.equal(older, "STALE");
    assert.equal(equal, "STALE");
    assert.equal(world.versions.get(DON_ID), 5);
    assert.equal(world.inbox.size, 3);
  });

  it("Property 12: every lower or equal projection version leaves the checkpoint unchanged", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        async (current, delta) => {
          const world = newWorld();
          const uow = build(world);
          const latest = await consumeDonationProjection(
            uow,
            projection("DonationUpdated", "latest", current),
          );
          assert.equal(latest, "APPLIED");
          const stale = Math.max(1, current - delta);
          const outcome = await consumeDonationProjection(
            uow,
            projection("DonationCancelled", "stale", stale),
          );
          assert.equal(outcome, "STALE");
          assert.equal(world.versions.get(DON_ID), current);
          assert.equal(world.history.length, 0);
          assert.equal(world.statuses.get(RES_ID), "RESERVED");
        },
      ),
      { numRuns: 50 },
    );
  });

  it("replaying an eventId is a duplicate with no second write", async () => {
    const world = newWorld();
    const uow = build(world);
    await consumeDonationProjection(
      uow,
      projection("DonationUpdated", "e1", 2),
    );
    world.versions.set(DON_ID, 1);
    const outcome = await consumeDonationProjection(
      uow,
      projection("DonationUpdated", "e1", 2),
    );
    assert.equal(outcome, "DUPLICATE");
    assert.equal(world.versions.get(DON_ID), 1);
  });

  it("rejects an unsupported type or a bad version", async () => {
    const uow = build(newWorld());
    await assert.rejects(
      consumeDonationProjection(uow, rejected("e1")),
      InvalidConsumedEventError,
    );
    await assert.rejects(
      consumeDonationProjection(
        uow,
        envelope("DonationUpdated", "e2", DON_ID, { aggregateVersion: 0 }),
      ),
      InvalidConsumedEventError,
    );
  });
});
