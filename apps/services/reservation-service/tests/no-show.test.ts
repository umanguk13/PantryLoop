import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import fc from "fast-check";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import cancelledSchema from "@pantryloop/contracts/events/ReservationCancelled.v1.schema.json" with { type: "json" };
import {
  createNoShow,
  type NoShowReservationRow,
  type NoShowTransactionContext,
  type NoShowUnitOfWork,
} from "../src/modules/reservation/application/no-show.ts";
import { compilePayloadValidators } from "../src/modules/reservation/infrastructure/outbox/outbox-writer.ts";
import { createNoShowRouter } from "../src/modules/reservation/presentation/no-show.router.ts";

// PL-007 task 12.1 unit tests: AC-015, AC-019, FR-060, FR-061, FR-064, PRV-004, A-06.

const RESERVATION_ID = "33333333-3333-4333-8333-333333333333";
const DONATION_ID = "11111111-1111-4111-8111-111111111111";
const DONOR_ORG = "44444444-4444-4444-8444-444444444444";
const NGO_ORG = "22222222-2222-4222-8222-222222222222";
const NGO_USER = "00000000-0000-4000-8000-0000000000a1";
const DONOR_USER = "00000000-0000-4000-8000-0000000000b2";
const ADMIN_USER = "00000000-0000-4000-8000-0000000000c3";
const OUTSIDER = "00000000-0000-4000-8000-0000000000d4";

const DEADLINE = new Date("2030-01-01T10:00:00.000Z");
const WINDOW_MINUTES = 45;
const AFTER_WINDOW = new Date(DEADLINE.getTime() + WINDOW_MINUTES * 60_000);
const BEFORE_WINDOW = new Date(AFTER_WINDOW.getTime() - 1);

interface Probe {
  [key: string]: unknown;
  error: { code: string };
}

const validators = compilePayloadValidators({
  ReservationCancelled: cancelledSchema,
});

interface Store {
  row: NoShowReservationRow;
  noShows: { reservationId: string; reportedBy: string; reason: string }[];
  history: {
    fromStatus: string | null;
    toStatus: string;
    actor: string;
    reason?: string;
  }[];
  audits: { action: string; metadata?: Record<string, unknown> }[];
  outbox: EventEnvelope[];
  denied: string[];
  reads: number;
}

const newRow = (status: string, mode: string): NoShowReservationRow => ({
  id: RESERVATION_ID,
  donationId: DONATION_ID,
  donorOrganizationId: DONOR_ORG,
  ngoOrganizationId: NGO_ORG,
  fulfillmentMode: mode,
  status,
  collectionDeadline: DEADLINE,
  version: 3,
  createdAt: new Date("2029-12-31T10:00:00.000Z"),
});

/** Commit on success, restore on throw. */
function fakeUnitOfWork(store: Store, hooks: { loseRace: boolean }) {
  const uow: NoShowUnitOfWork = {
    async run<T>(work: (ctx: NoShowTransactionContext) => Promise<T>) {
      const saved = {
        row: store.row,
        noShows: [...store.noShows],
        history: [...store.history],
        audits: [...store.audits],
        outbox: [...store.outbox],
      };
      store.reads += 1;
      const ctx: NoShowTransactionContext = {
        repositories: {
          reservations: {
            findById: () => Promise.resolve(store.row),
            markNoShow: () => {
              if (hooks.loseRace || store.row.status !== "ACCEPTED") {
                return Promise.resolve(0);
              }
              store.row = {
                ...store.row,
                status: "NO_SHOW",
                version: store.row.version + 1,
              };
              return Promise.resolve(1);
            },
          },
          statusHistory: {
            append: (_access, _id, entry) => {
              store.history.push({
                fromStatus: entry.fromStatus,
                toStatus: entry.toStatus,
                actor: entry.actor,
                ...(entry.reason === undefined ? {} : { reason: entry.reason }),
              });
              return Promise.resolve();
            },
          },
          noShows: {
            create: (_access, reservationId, data) => {
              store.noShows.push({
                reservationId,
                reportedBy: data.reportedBy,
                reason: data.reason,
              });
              return Promise.resolve();
            },
          },
        },
        audit: {
          record: (entry) => {
            store.audits.push({
              action: entry.action,
              ...(entry.metadata === undefined
                ? {}
                : { metadata: { ...entry.metadata } }),
            });
            return Promise.resolve();
          },
        },
        outbox: {
          add: (event) => {
            const result = validators.get(event.eventType)?.(event.payload);
            assert.ok(
              result?.valid,
              `invalid payload: ${String(result?.issues)}`,
            );
            store.outbox.push(event);
            return Promise.resolve();
          },
        },
      };
      try {
        return await work(ctx);
      } catch (error) {
        store.row = saved.row;
        store.noShows = saved.noShows;
        store.history = saved.history;
        store.audits = saved.audits;
        store.outbox = saved.outbox;
        throw error;
      }
    },
  };
  return uow;
}

interface HarnessOptions {
  status?: string;
  mode?: string;
  now?: Date;
  /** `null` leaves the policy unset. */
  windowMinutes?: number | null;
  loseRace?: boolean;
}

async function harness(options: HarnessOptions = {}) {
  const auth = await TestAuthProvider.create();
  const store: Store = {
    row: newRow(
      options.status ?? "ACCEPTED",
      options.mode ?? "NGO_SELF_PICKUP",
    ),
    noShows: [],
    history: [],
    audits: [],
    outbox: [],
    denied: [],
    reads: 0,
  };
  const members = new Map<string, string>([
    [NGO_USER, NGO_ORG],
    [DONOR_USER, DONOR_ORG],
  ]);
  const windowMinutes =
    options.windowMinutes === undefined
      ? WINDOW_MINUTES
      : options.windowMinutes;
  const noShow = createNoShow({
    unitOfWork: fakeUnitOfWork(store, { loseRace: options.loseRace === true }),
    pickupWindowMinutes: windowMinutes ?? undefined,
    now: () => options.now ?? AFTER_WINDOW,
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createNoShowRouter({
      auth: {
        authProvider: auth,
        accounts: {
          getAccountContext: (userId: string) =>
            Promise.resolve({
              accountStatus: "ACTIVE" as const,
              platformRoles:
                userId === ADMIN_USER ? ["PLATFORM_ADMIN" as const] : [],
            }),
        },
      },
      scope: {
        reservations: {
          findParties: (id: string) =>
            Promise.resolve(
              id === RESERVATION_ID
                ? {
                    reservationId: RESERVATION_ID,
                    ngoOrganizationId: NGO_ORG,
                    donorOrganizationId: DONOR_ORG,
                  }
                : null,
            ),
        },
        organizations: {
          checkMembership: (organizationId: string, userId: string) =>
            Promise.resolve({
              active: members.get(userId) === organizationId,
              role: null,
            } as never),
        },
        audit: {
          record: (entry) => {
            store.denied.push(entry.action);
            return Promise.resolve();
          },
        },
      },
      noShow,
    }),
  );
  app.use(
    errorHandler(
      createLogger({
        service: "reservation-service",
        level: "error",
        write: () => undefined,
      }),
    ),
  );
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const post = async (user: string, body: unknown) => {
    const res = await fetch(
      `http://127.0.0.1:${port}/api/v1/reservations/${RESERVATION_ID}/no-show`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
        },
        body: JSON.stringify(body),
      },
    );
    return {
      status: res.status,
      cacheControl: res.headers.get("cache-control"),
      json: (await res.json()) as Probe,
    };
  };
  return {
    store,
    post,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

for (const [user, side] of [
  [NGO_USER, "NGO"],
  [DONOR_USER, "DONOR"],
] as const) {
  for (const mode of ["NGO_SELF_PICKUP", "DELIVERY_PARTNER"]) {
    test(`AC-015: ${side} records a no-show on an ACCEPTED ${mode} reservation once the window has elapsed`, async () => {
      const h = await harness({ mode });
      try {
        const reason = "કોઈ આવ્યું નહીં — nobody came 🕒";
        const r = await h.post(user, { reason });
        assert.equal(r.status, 200);
        assert.equal(r.cacheControl, "no-store");
        assert.equal(r.json["status"], "NO_SHOW");
        assert.equal(r.json["version"], 4);
        assert.deepEqual(h.store.noShows, [
          { reservationId: RESERVATION_ID, reportedBy: user, reason },
        ]);
        assert.deepEqual(h.store.history, [
          { fromStatus: "ACCEPTED", toStatus: "NO_SHOW", actor: user, reason },
        ]);
        assert.deepEqual(
          h.store.audits.map((a) => a.action),
          ["reservation.no_show"],
        );
        assert.equal(h.store.outbox.length, 1);
        const event = h.store.outbox[0] as EventEnvelope;
        assert.equal(event.eventType, "ReservationCancelled");
        assert.deepEqual(event.payload, {
          reservationId: RESERVATION_ID,
          donationId: DONATION_ID,
          ngoOrganizationId: NGO_ORG,
          donorOrganizationId: DONOR_ORG,
          cancelledBy: side,
          noShow: true,
          aggregateVersion: 4,
        });
        // The reason never reaches events or audit metadata.
        assert.ok(!JSON.stringify(h.store.outbox).includes("nobody"));
        assert.ok(!JSON.stringify(h.store.audits).includes("nobody"));
      } finally {
        await h.close();
      }
    });
  }
}

test("Property 17: generated no-show facts affect only the reservation and no-show record", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("NGO_SELF_PICKUP", "DELIVERY_PARTNER"),
      fc.constantFrom([NGO_USER, "NGO"], [DONOR_USER, "DONOR"]),
      fc
        .string({ minLength: 1, maxLength: 100 })
        .filter((value) => value.trim().length > 0),
      async (mode, [user, side], reason) => {
        const h = await harness({ mode });
        try {
          const result = await h.post(user, { reason });
          assert.equal(result.status, 200);
          assert.equal(h.store.row.status, "NO_SHOW");
          assert.equal(h.store.noShows.length, 1);
          assert.equal(h.store.noShows[0]?.reportedBy, user);
          assert.equal(h.store.noShows[0]?.reason, reason.trim());
          assert.equal(h.store.history.length, 1);
          assert.equal(h.store.outbox.length, 1);
          assert.equal(
            (h.store.outbox[0]?.payload as Record<string, unknown>)[
              "cancelledBy"
            ],
            side,
          );
          assert.ok(
            !JSON.stringify(h.store.outbox).includes(JSON.stringify(reason)),
          );
          assert.ok(
            !JSON.stringify(h.store.audits).includes(JSON.stringify(reason)),
          );
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 4 },
  );
});

test("FR-060: the window is measured from the collection deadline, and one millisecond early is rejected", async () => {
  const early = await harness({ now: BEFORE_WINDOW });
  try {
    const r = await early.post(NGO_USER, { reason: "early" });
    assert.equal(r.status, 409);
    assert.equal(r.json["error"].code, "INVALID_STATE_TRANSITION");
    assert.equal(r.cacheControl, "no-store");
    assert.equal(early.store.row.status, "ACCEPTED");
    assert.equal(early.store.noShows.length, 0);
    assert.equal(early.store.history.length, 0);
    assert.equal(early.store.audits.length, 0);
    assert.equal(early.store.outbox.length, 0);
  } finally {
    await early.close();
  }
  const exact = await harness({ now: AFTER_WINDOW });
  try {
    assert.equal(
      (await exact.post(NGO_USER, { reason: "on time" })).status,
      200,
    );
  } finally {
    await exact.close();
  }
});

test("FR-064, AC-019: an unset pickup window is 503 POLICY_NOT_CONFIGURED with no read and no write", async () => {
  const h = await harness({ windowMinutes: null });
  try {
    const r = await h.post(NGO_USER, { reason: "x" });
    assert.equal(r.status, 503);
    assert.equal(r.json["error"].code, "POLICY_NOT_CONFIGURED");
    assert.equal(r.cacheControl, "no-store");
    assert.equal(h.store.reads, 0);
    assert.equal(h.store.noShows.length, 0);
    assert.equal(h.store.outbox.length, 0);
  } finally {
    await h.close();
  }
});

test("Property 19: missing pickup policy fails closed for arbitrary reasons and modes", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("NGO_SELF_PICKUP", "DELIVERY_PARTNER"),
      fc
        .string({ minLength: 1, maxLength: 100 })
        .filter((value) => value.trim().length > 0),
      async (mode, reason) => {
        const h = await harness({ mode, windowMinutes: null });
        try {
          const result = await h.post(NGO_USER, { reason });
          assert.equal(result.status, 503);
          assert.equal(result.json.error.code, "POLICY_NOT_CONFIGURED");
          assert.equal(h.store.reads, 0);
          assert.equal(h.store.noShows.length, 0);
          assert.equal(h.store.history.length, 0);
          assert.equal(h.store.outbox.length, 0);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 4 },
  );
});

test("only ACCEPTED is legal: other statuses are 409 INVALID_STATE_TRANSITION and write nothing", async () => {
  for (const status of [
    "RESERVED",
    "CANCELLED",
    "EXPIRED",
    "REJECTED",
    "NO_SHOW",
  ]) {
    const h = await harness({ status });
    try {
      const r = await h.post(NGO_USER, { reason: "x" });
      assert.equal(r.status, 409, status);
      assert.equal(r.json["error"].code, "INVALID_STATE_TRANSITION");
      assert.equal(h.store.noShows.length, 0);
      assert.equal(h.store.history.length, 0);
      assert.equal(h.store.audits.length, 0);
      assert.equal(h.store.outbox.length, 0);
    } finally {
      await h.close();
    }
  }
});

test("a lost race (zero rows affected) is 409 and creates no NoShowRecord", async () => {
  const h = await harness({ loseRace: true });
  try {
    const r = await h.post(DONOR_USER, { reason: "late" });
    assert.equal(r.status, 409);
    assert.equal(r.json["error"].code, "INVALID_STATE_TRANSITION");
    assert.equal(h.store.noShows.length, 0);
    assert.equal(h.store.outbox.length, 0);
  } finally {
    await h.close();
  }
});

test("a second no-show after the first succeeded is 409 and leaves exactly one record and one event", async () => {
  const h = await harness();
  try {
    assert.equal((await h.post(NGO_USER, { reason: "a" })).status, 200);
    assert.equal((await h.post(DONOR_USER, { reason: "b" })).status, 409);
    assert.equal(h.store.noShows.length, 1);
    assert.equal(h.store.outbox.length, 1);
  } finally {
    await h.close();
  }
});

test("a caller on neither side is 404 with a DENIED audit, and a Platform_Admin is 403", async () => {
  const h = await harness();
  try {
    assert.equal((await h.post(OUTSIDER, { reason: "x" })).status, 404);
    assert.deepEqual(h.store.denied, ["access.denied"]);
    assert.equal((await h.post(ADMIN_USER, { reason: "x" })).status, 403);
    assert.equal(h.store.row.status, "ACCEPTED");
    assert.equal(h.store.noShows.length, 0);
  } finally {
    await h.close();
  }
});

test("a missing, blank, oversize or extra-field body is 400 VALIDATION_FAILED and changes nothing", async () => {
  const h = await harness();
  try {
    const bad: unknown[] = [
      {},
      { reason: "   " },
      { reason: "x".repeat(501) },
      { reason: "ok", extra: 1 },
      { reason: 5 },
    ];
    for (const body of bad) {
      const r = await h.post(NGO_USER, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json["error"].code, "VALIDATION_FAILED");
    }
    assert.equal(h.store.row.status, "ACCEPTED");
    assert.equal(h.store.noShows.length, 0);
  } finally {
    await h.close();
  }
});
