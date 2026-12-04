import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  createExpiryPoller,
  expiryCutoff,
  runExpirySweep,
  SCHEDULER_ACTOR,
  type ExpiryReservationRecord,
  type ExpiryTransactionContext,
  type ExpiryUnitOfWork,
} from "../src/modules/reservation/application/expire-scheduler.ts";
import { loadConfig } from "@pantryloop/backend-common";
import { serviceConfigSchema } from "../src/config/config.ts";
import { buildDependencyChecks } from "../src/observability/dependency-checks.ts";

const NOW = new Date("2026-11-26T12:00:00.000Z");
const uuid = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface Row extends ExpiryReservationRecord {
  status: string;
  version: number;
}

/** In-memory stand-in for the transactional repositories. Writes are applied only if the work resolves. */
function createFake(rows: Row[]) {
  const history: { id: string; from: unknown; to: string; actor: string }[] =
    [];
  const audits: { actor: string; action: string; resource: string }[] = [];
  const events: EventEnvelope[] = [];
  const lockCalls: { now: Date; limit: number }[] = [];
  let failOn: string | undefined;

  const unitOfWork: ExpiryUnitOfWork = {
    async run<T>(work: (ctx: ExpiryTransactionContext) => Promise<T>) {
      const snapshot = rows.map((r) => ({ ...r }));
      const hist = history.length;
      const aud = audits.length;
      const ev = events.length;
      try {
        return await work({
          repositories: {
            reservations: {
              lockExpiryCandidates: (_a, q) => {
                lockCalls.push(q);
                return Promise.resolve(
                  rows
                    .filter(
                      (r) =>
                        ["RESERVED", "ACCEPTED"].includes(r.status) &&
                        r.collectionDeadline < q.now,
                    )
                    .slice(0, q.limit)
                    .map((r) => r.id),
                );
              },
              findById: (_a, id) =>
                Promise.resolve(copyOf(rows.find((r) => r.id === id))),
              expire: (_a, id) => {
                const row = rows.find((r) => r.id === id);
                if (
                  row === undefined ||
                  !["RESERVED", "ACCEPTED"].includes(row.status)
                ) {
                  return Promise.resolve(0);
                }
                row.status = "EXPIRED";
                row.version += 1;
                return Promise.resolve(1);
              },
            },
            statusHistory: {
              append: (_a, id, entry) => {
                if (failOn === id) return Promise.reject(new Error("boom"));
                history.push({
                  id,
                  from: entry.fromStatus,
                  to: entry.toStatus,
                  actor: entry.actor,
                });
                return Promise.resolve();
              },
            },
          },
          audit: {
            record: (e) => {
              audits.push({
                actor: e.actor,
                action: e.action,
                resource: e.resource,
              });
              return Promise.resolve();
            },
          },
          outbox: {
            add: (e) => {
              events.push(e);
              return Promise.resolve();
            },
          },
        });
      } catch (error) {
        rows.splice(0, rows.length, ...snapshot);
        history.length = hist;
        audits.length = aud;
        events.length = ev;
        throw error;
      }
    },
  };
  return {
    unitOfWork,
    history,
    audits,
    events,
    lockCalls,
    failOn: (id: string) => {
      failOn = id;
    },
  };
}

const copyOf = (r: Row | undefined): Row | null =>
  r === undefined ? null : { ...r };

const row = (n: number, status: string, deadlineIso: string): Row => ({
  id: uuid(n),
  donationId: uuid(100 + n),
  ngoOrganizationId: uuid(200 + n),
  status,
  collectionDeadline: new Date(deadlineIso),
  version: 1,
});

const PAST = "2026-11-26T11:00:00.000Z";
const FUTURE = "2026-11-26T13:00:00.000Z";

test("expires only past-deadline RESERVED and ACCEPTED reservations", async () => {
  const rows = [
    row(1, "RESERVED", PAST),
    row(2, "ACCEPTED", PAST),
    row(3, "RESERVED", FUTURE),
    row(4, "CANCELLED", PAST),
  ];
  const fake = createFake(rows);
  const result = await runExpirySweep({
    unitOfWork: fake.unitOfWork,
    policy: { expiryPollIntervalMs: 60_000 },
    now: () => NOW,
  });
  assert.deepEqual(result, {
    ran: true,
    candidates: 2,
    expired: 2,
    skipped: 0,
    failed: 0,
  });
  assert.deepEqual(
    rows.map((r) => r.status),
    ["EXPIRED", "EXPIRED", "RESERVED", "CANCELLED"],
  );
  assert.deepEqual(
    fake.history.map((h) => [h.from, h.to, h.actor]),
    [
      ["RESERVED", "EXPIRED", SCHEDULER_ACTOR],
      ["ACCEPTED", "EXPIRED", SCHEDULER_ACTOR],
    ],
  );
  assert.equal(fake.audits.length, 2);
  assert.equal(fake.audits[0]?.action, "reservation.expire");
  assert.equal(fake.audits[0]?.actor, SCHEDULER_ACTOR);
  assert.deepEqual(
    fake.events.map((e) => [e.eventType, e.aggregateId, e.payload]),
    [
      [
        "ReservationExpired",
        uuid(1),
        {
          reservationId: uuid(1),
          donationId: uuid(101),
          ngoOrganizationId: uuid(201),
          priorStatus: "RESERVED",
          aggregateVersion: 2,
        },
      ],
      [
        "ReservationExpired",
        uuid(2),
        {
          reservationId: uuid(2),
          donationId: uuid(102),
          ngoOrganizationId: uuid(202),
          priorStatus: "ACCEPTED",
          aggregateVersion: 2,
        },
      ],
    ],
  );
});

test("Property 15/16: each generated deadline is evaluated independently and a repeat sweep is a no-op", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          status: fc.constantFrom(
            "RESERVED",
            "ACCEPTED",
            "CANCELLED",
            "REJECTED",
          ),
          offsetMinutes: fc.integer({ min: -180, max: 180 }),
        }),
        { minLength: 1, maxLength: 24 },
      ),
      async (cases) => {
        const rows = cases.map(({ status, offsetMinutes }, index) => {
          const deadline = new Date(
            NOW.getTime() + offsetMinutes * 60_000,
          ).toISOString();
          return row(index + 1, status, deadline);
        });
        const expectedExpired = cases.filter(
          ({ status, offsetMinutes }) =>
            ["RESERVED", "ACCEPTED"].includes(status) && offsetMinutes < 0,
        ).length;
        const fake = createFake(rows);
        const dependencies = {
          unitOfWork: fake.unitOfWork,
          policy: { expiryPollIntervalMs: 60_000 },
          now: () => NOW,
        };
        const first = await runExpirySweep(dependencies);
        assert.equal(first.expired, expectedExpired);
        assert.deepEqual(
          rows.map((reservation) => reservation.status),
          cases.map(({ status, offsetMinutes }) =>
            ["RESERVED", "ACCEPTED"].includes(status) && offsetMinutes < 0
              ? "EXPIRED"
              : status,
          ),
        );
        const historyCount = fake.history.length;
        const eventCount = fake.events.length;
        const second = await runExpirySweep(dependencies);
        assert.equal(second.candidates, 0);
        assert.equal(fake.history.length, historyCount);
        assert.equal(fake.events.length, eventCount);
      },
    ),
    { numRuns: 50 },
  );
});

test("running the sweep twice produces no duplicate history row or event", async () => {
  const fake = createFake([row(1, "RESERVED", PAST)]);
  const deps = {
    unitOfWork: fake.unitOfWork,
    policy: { expiryPollIntervalMs: 60_000 },
    now: () => NOW,
  };
  await runExpirySweep(deps);
  const second = await runExpirySweep(deps);
  assert.equal(second.candidates, 0);
  assert.equal(fake.history.length, 1);
  assert.equal(fake.events.length, 1);
});

test("a candidate already moved by another process is skipped, not duplicated", async () => {
  const rows = [row(1, "RESERVED", PAST)];
  const fake = createFake(rows);
  const base = fake.unitOfWork;
  // Another worker cancels the reservation between candidate selection and the transition.
  let calls = 0;
  const racing: ExpiryUnitOfWork = {
    run: async (work) => {
      calls += 1;
      if (calls === 2) {
        const [r] = rows;
        if (r !== undefined) r.status = "CANCELLED";
      }
      return base.run(work);
    },
  };
  const result = await runExpirySweep({
    unitOfWork: racing,
    policy: { expiryPollIntervalMs: 60_000 },
    now: () => NOW,
  });
  assert.equal(result.candidates, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.expired, 0);
  assert.equal(fake.history.length, 0);
  assert.equal(fake.events.length, 0);
});

test("one failing reservation does not stop or affect another", async () => {
  const rows = [row(1, "RESERVED", PAST), row(2, "RESERVED", PAST)];
  const fake = createFake(rows);
  fake.failOn(uuid(1));
  const errors: string[] = [];
  const result = await runExpirySweep({
    unitOfWork: fake.unitOfWork,
    policy: { expiryPollIntervalMs: 60_000 },
    now: () => NOW,
    onCandidateError: (id) => errors.push(id),
  });
  assert.equal(result.failed, 1);
  assert.equal(result.expired, 1);
  assert.deepEqual(errors, [uuid(1)]);
  assert.deepEqual(
    rows.map((r) => r.status),
    ["RESERVED", "EXPIRED"],
  );
  assert.deepEqual(
    fake.events.map((e) => e.aggregateId),
    [uuid(2)],
  );
});

test("does nothing when the poll interval is unset", async () => {
  const fake = createFake([row(1, "RESERVED", PAST)]);
  const result = await runExpirySweep({
    unitOfWork: fake.unitOfWork,
    policy: {},
    now: () => NOW,
  });
  assert.equal(result.ran, false);
  assert.equal(fake.lockCalls.length, 0);
  assert.equal(fake.events.length, 0);
});

test("grace minutes apply only when configured", async () => {
  assert.equal(expiryCutoff(NOW, undefined).getTime(), NOW.getTime());
  assert.equal(expiryCutoff(NOW, 30).toISOString(), "2026-11-26T11:30:00.000Z");
  const rows = [row(1, "RESERVED", PAST)];
  const fake = createFake(rows);
  // 60-minute grace: a deadline one hour ago is not yet past the cutoff.
  const graced = await runExpirySweep({
    unitOfWork: fake.unitOfWork,
    policy: { expiryPollIntervalMs: 60_000, deadlineGraceMinutes: 60 },
    now: () => NOW,
  });
  assert.equal(graced.candidates, 0);
  assert.equal(rows[0]?.status, "RESERVED");
});

test("poller runs sweeps on the interval, never overlaps, and stops", async () => {
  let active = 0;
  let maxActive = 0;
  let sweeps = 0;
  const poller = createExpiryPoller({
    policy: { expiryPollIntervalMs: 5 },
    sweep: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      sweeps += 1;
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
    },
  });
  poller.start();
  assert.equal(poller.isRunning(), true);
  // Wait for the condition, not a fixed time: a loaded machine can delay timers well past 80 ms.
  const deadline = Date.now() + 5_000;
  while (sweeps < 2 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5));
  }
  await poller.stop();
  const after = sweeps;
  assert.ok(after >= 2);
  assert.equal(maxActive, 1);
  assert.equal(poller.isRunning(), false);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(sweeps, after);
});

test("poller with no interval does not run", async () => {
  let sweeps = 0;
  const poller = createExpiryPoller({
    policy: {},
    sweep: () => {
      sweeps += 1;
      return Promise.resolve();
    },
  });
  poller.start();
  assert.equal(poller.isRunning(), false);
  await poller.stop();
  assert.equal(sweeps, 0);
});

test("poller reports a sweep failure and keeps polling", async () => {
  let sweeps = 0;
  const errors: unknown[] = [];
  const poller = createExpiryPoller({
    policy: { expiryPollIntervalMs: 5 },
    sweep: () => {
      sweeps += 1;
      return Promise.reject(new Error("db down"));
    },
    onError: (e) => errors.push(e),
  });
  poller.start();
  const deadline = Date.now() + 5_000;
  while (sweeps < 2 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5));
  }
  await poller.stop();
  assert.ok(sweeps >= 2);
  assert.equal(errors.length, sweeps);
});

test("readiness lists the expiry scheduler as a non-critical check", async () => {
  const unset = buildDependencyChecks(
    loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "reservation-service",
      PORT: "3004",
    }),
  );
  const check = unset.find((c) => c.name === "expiry-scheduler");
  assert.ok(check);
  assert.equal(check.critical, false);
  assert.equal(await check.check(), false);

  const env = {
    SERVICE_NAME: "reservation-service",
    PORT: "3004",
    RESERVATION_EXPIRY_POLL_INTERVAL_MS: "60000",
  };
  const set = loadConfig(serviceConfigSchema, env);
  assert.equal(
    buildDependencyChecks(set).some((c) => c.name === "expiry-scheduler"),
    false,
  );
  const running = buildDependencyChecks(set, {
    expirySchedulerRunning: () => true,
  }).find((c) => c.name === "expiry-scheduler");
  assert.equal(await running?.check(), true);
});
