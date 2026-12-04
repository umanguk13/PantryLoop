import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import auditSchema from "@pantryloop/contracts/events/AuditEventRecorded.v1.schema.json" with { type: "json" };
import expiredSchema from "@pantryloop/contracts/events/ReservationExpired.v1.schema.json" with { type: "json" };
import {
  SCHEDULER_ACTOR,
  runExpirySweep,
  type ExpirySweepDeps,
} from "../../src/modules/reservation/application/expire-scheduler.ts";
import {
  asTransactionalClient,
  type ReservationTx,
} from "../../src/modules/reservation/infrastructure/prisma/client.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import {
  createReservationRepositories,
  type ReservationRepositories,
} from "../../src/modules/reservation/infrastructure/prisma/repositories.ts";
import { UnitOfWork } from "../../src/modules/reservation/infrastructure/prisma/unit-of-work.ts";
import { createAuditWriter } from "../../src/modules/reservation/infrastructure/audit/audit-writer.ts";
import {
  compilePayloadValidators,
  createOutboxWriter,
} from "../../src/modules/reservation/infrastructure/outbox/outbox-writer.ts";
import {
  RT_URL,
  SKIP_REASON,
  connect,
  countRows,
  queryOne,
  type DbClient,
} from "./db.ts";
import { buildAuditEvent, createPrisma } from "./harness.ts";

// PL-007 task 11.2: AC-014, FR-052, FR-053 against the real database and the real unit of work.
// The database is shared, so every assertion is scoped to rows this file inserted under random donation
// IDs. A sweep may also expire past-deadline rows left by other tests; those are not asserted on.
// reservation_rt cannot delete history, audit or outbox rows, so rows are left in place.

const expiryValidators = compilePayloadValidators({
  AuditEventRecorded: auditSchema,
  ReservationExpired: expiredSchema,
});

const INSERT = `INSERT INTO reservation.reservation
  (donation_id, donor_organization_id, ngo_organization_id, fulfillment_mode, status,
   collection_deadline, donation_aggregate_version, created_by, updated_at)
  VALUES ($1, $2, $3, 'NGO_SELF_PICKUP', $4, now() + ($5 || ' seconds')::interval, 1, 'test-user', now())
  RETURNING id::text AS id`;

describe("expiry scheduler (real database)", { skip: SKIP_REASON }, () => {
  let prisma: PrismaClient;
  let pg: DbClient;
  let uow: UnitOfWork<ReservationRepositories, ReservationTx>;

  before(async () => {
    prisma = createPrisma();
    pg = await connect(RT_URL as string);
    uow = new UnitOfWork<ReservationRepositories, ReservationTx>({
      client: asTransactionalClient(prisma),
      factories: {
        repositories: createReservationRepositories,
        outbox: (tx) =>
          createOutboxWriter(tx, { validators: expiryValidators }),
        audit: (tx) =>
          createAuditWriter(
            tx,
            createOutboxWriter(tx, { validators: expiryValidators }),
            { buildAuditEvent },
          ),
      },
    });
  });
  after(async () => {
    await pg?.end();
    await prisma?.$disconnect();
  });

  const deps = (): ExpirySweepDeps => ({
    unitOfWork: uow,
    policy: { expiryPollIntervalMs: 60_000 },
    batchSize: 100_000,
  });

  async function seed(status: string, deadlineOffsetSeconds: number) {
    const donationId = randomUUID();
    const row = await queryOne<{ id: string }>(pg, INSERT, [
      donationId,
      randomUUID(),
      randomUUID(),
      status,
      String(deadlineOffsetSeconds),
    ]);
    assert.ok(row);
    return { id: row.id, donationId };
  }

  const statusOf = async (id: string) =>
    (
      await queryOne<{ status: string; version: number }>(
        pg,
        "SELECT status, version FROM reservation.reservation WHERE id = $1",
        [id],
      )
    )?.status;
  const expiredHistory = (id: string) =>
    countRows(
      pg,
      "SELECT count(*) AS n FROM reservation.status_history WHERE reservation_id = $1 AND to_status = 'EXPIRED'",
      id,
    );
  const expiredEvents = (id: string) =>
    countRows(
      pg,
      "SELECT count(*) AS n FROM reservation.outbox WHERE event_type = 'ReservationExpired' AND payload->>'aggregateId' = $1",
      id,
    );
  const expiredAudit = (id: string) =>
    countRows(
      pg,
      "SELECT count(*) AS n FROM reservation.audit_event WHERE resource = $1 AND action = 'reservation.expire'",
      `reservation:${id}`,
    );

  test("AC-014: a mixed-deadline set expires exactly the past-deadline active reservations", async () => {
    const pastReserved = await seed("RESERVED", -3600);
    const pastAccepted = await seed("ACCEPTED", -60);
    const futureReserved = await seed("RESERVED", 3600);
    const futureAccepted = await seed("ACCEPTED", 86_400);
    const pastCancelled = await seed("CANCELLED", -3600);
    const pastNoShow = await seed("NO_SHOW", -3600);

    const result = await runExpirySweep(deps());
    assert.equal(result.ran, true);
    assert.equal(result.failed, 0);

    assert.equal(await statusOf(pastReserved.id), "EXPIRED");
    assert.equal(await statusOf(pastAccepted.id), "EXPIRED");
    assert.equal(await statusOf(futureReserved.id), "RESERVED");
    assert.equal(await statusOf(futureAccepted.id), "ACCEPTED");
    assert.equal(await statusOf(pastCancelled.id), "CANCELLED");
    assert.equal(await statusOf(pastNoShow.id), "NO_SHOW");

    for (const r of [pastReserved, pastAccepted]) {
      assert.equal(await expiredHistory(r.id), 1);
      assert.equal(await expiredEvents(r.id), 1);
      assert.equal(await expiredAudit(r.id), 1);
    }
    for (const r of [
      futureReserved,
      futureAccepted,
      pastCancelled,
      pastNoShow,
    ]) {
      assert.equal(await expiredHistory(r.id), 0);
      assert.equal(await expiredEvents(r.id), 0);
      assert.equal(await expiredAudit(r.id), 0);
    }

    const history = await queryOne<{
      from_status: string;
      actor: string;
    }>(
      pg,
      "SELECT from_status, actor FROM reservation.status_history WHERE reservation_id = $1 AND to_status = 'EXPIRED'",
      [pastAccepted.id],
    );
    assert.equal(history?.from_status, "ACCEPTED");
    assert.equal(history?.actor, SCHEDULER_ACTOR);
    const version = await queryOne<{ version: number }>(
      pg,
      "SELECT version FROM reservation.reservation WHERE id = $1",
      [pastAccepted.id],
    );
    assert.equal(version?.version, 2);
  });

  test("FR-052: two concurrent sweeps over an overlapping set expire each reservation exactly once", async () => {
    const set = await Promise.all(
      Array.from({ length: 25 }, () => seed("RESERVED", -600)),
    );

    const [a, b] = await Promise.all([
      runExpirySweep(deps()),
      runExpirySweep(deps()),
    ]);
    assert.equal(a.failed, 0);
    assert.equal(b.failed, 0);

    for (const r of set) {
      assert.equal(await statusOf(r.id), "EXPIRED");
      assert.equal(await expiredHistory(r.id), 1, `history for ${r.id}`);
      assert.equal(await expiredEvents(r.id), 1, `event for ${r.id}`);
      assert.equal(await expiredAudit(r.id), 1, `audit for ${r.id}`);
      const v = await queryOne<{ version: number }>(
        pg,
        "SELECT version FROM reservation.reservation WHERE id = $1",
        [r.id],
      );
      assert.equal(v?.version, 2, "version incremented exactly once");
    }
  });

  test("FR-053: running the sweep twice produces no duplicate event or status-history row", async () => {
    const r = await seed("ACCEPTED", -120);
    const keep = await seed("RESERVED", 3600);

    await runExpirySweep(deps());
    const second = await runExpirySweep(deps());
    assert.equal(second.failed, 0);

    assert.equal(await statusOf(r.id), "EXPIRED");
    assert.equal(await expiredHistory(r.id), 1);
    assert.equal(await expiredEvents(r.id), 1);
    assert.equal(await expiredAudit(r.id), 1);
    assert.equal(await statusOf(keep.id), "RESERVED");
    assert.equal(await expiredEvents(keep.id), 0);
  });

  test("FR-051: with no poll interval configured the sweep does nothing", async () => {
    const r = await seed("RESERVED", -600);
    const result = await runExpirySweep({
      ...deps(),
      policy: {},
    });
    assert.equal(result.ran, false);
    assert.equal(await statusOf(r.id), "RESERVED");
    // Leave no past-deadline active row behind for other tests.
    await runExpirySweep(deps());
    assert.equal(await statusOf(r.id), "EXPIRED");
  });
});
