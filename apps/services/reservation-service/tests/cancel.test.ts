import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import fc from "fast-check";
import {
  AppError,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import cancelledSchema from "@pantryloop/contracts/events/ReservationCancelled.v1.schema.json" with { type: "json" };
import {
  createCancel,
  type CancelReservationRow,
  type CancelTransactionContext,
  type CancelUnitOfWork,
} from "../src/modules/reservation/application/cancel.ts";
import { compilePayloadValidators } from "../src/modules/reservation/infrastructure/outbox/outbox-writer.ts";
import { createCancelRouter } from "../src/modules/reservation/presentation/cancel.router.ts";
import { createReservationTenantScope } from "../src/modules/reservation/domain/tenant-scope.ts";

// PL-007 task 10.1 unit tests: AC-012, FR-040 to FR-043, FR-044 (zero-row mapping), PRV-004.

const RESERVATION_ID = "33333333-3333-4333-8333-333333333333";
const DONATION_ID = "11111111-1111-4111-8111-111111111111";
const DONOR_ORG = "44444444-4444-4444-8444-444444444444";
const NGO_ORG = "22222222-2222-4222-8222-222222222222";
const NGO_USER = "00000000-0000-4000-8000-0000000000a1";
const DONOR_USER = "00000000-0000-4000-8000-0000000000b2";
const ADMIN_USER = "00000000-0000-4000-8000-0000000000c3";
const OUTSIDER = "00000000-0000-4000-8000-0000000000d4";

interface Probe {
  [key: string]: unknown;
  error: { code: string };
}

const validators = compilePayloadValidators({
  ReservationCancelled: cancelledSchema,
});

interface Store {
  row: CancelReservationRow;
  history: {
    fromStatus: string | null;
    toStatus: string;
    actor: string;
    reason?: string;
  }[];
  audits: { action: string; metadata?: Record<string, unknown> }[];
  outbox: EventEnvelope[];
  denied: string[];
}

const newRow = (
  status: string,
  mode = "NGO_SELF_PICKUP",
): CancelReservationRow => ({
  id: RESERVATION_ID,
  donationId: DONATION_ID,
  donorOrganizationId: DONOR_ORG,
  ngoOrganizationId: NGO_ORG,
  fulfillmentMode: mode,
  status,
  collectionDeadline: new Date("2030-01-01T10:00:00.000Z"),
  version: 1,
  createdAt: new Date("2029-12-31T10:00:00.000Z"),
});

/** Commit on success, restore on throw. */
function fakeUnitOfWork(store: Store, hooks: { loseRace?: boolean }) {
  const uow: CancelUnitOfWork = {
    async run<T>(work: (ctx: CancelTransactionContext) => Promise<T>) {
      const saved = {
        row: store.row,
        history: [...store.history],
        audits: [...store.audits],
        outbox: [...store.outbox],
      };
      const ctx: CancelTransactionContext = {
        repositories: {
          reservations: {
            findById: () => Promise.resolve(store.row),
            cancel: (_access, _id, options) => {
              if (hooks.loseRace === true) return Promise.resolve(0);
              const allowed = options?.allowedFrom ?? ["RESERVED", "ACCEPTED"];
              if (
                !["RESERVED", "ACCEPTED"].includes(store.row.status) ||
                !allowed.includes(store.row.status as "RESERVED")
              ) {
                return Promise.resolve(0);
              }
              store.row = {
                ...store.row,
                status: "CANCELLED",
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
        store.history = saved.history;
        store.audits = saved.audits;
        store.outbox = saved.outbox;
        throw error;
      }
    },
  };
  return uow;
}

async function harness(
  status = "RESERVED",
  options: { loseRace?: boolean; mode?: string } = {},
) {
  const auth = await TestAuthProvider.create();
  const store: Store = {
    row: newRow(status, options.mode),
    history: [],
    audits: [],
    outbox: [],
    denied: [],
  };
  const members = new Map<string, string>([
    [NGO_USER, NGO_ORG],
    [DONOR_USER, DONOR_ORG],
  ]);
  const cancel = createCancel({
    unitOfWork: fakeUnitOfWork(store, {
      loseRace: options.loseRace === true,
    }),
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createCancelRouter({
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
      cancel,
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
  const post = async (
    user: string,
    body: unknown,
    id: string = RESERVATION_ID,
  ) => {
    const res = await fetch(
      `http://127.0.0.1:${port}/api/v1/reservations/${id}/cancel`,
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

for (const from of ["RESERVED", "ACCEPTED"]) {
  for (const [user, side] of [
    [NGO_USER, "NGO"],
    [DONOR_USER, "DONOR"],
  ] as const) {
    test(`AC-012: ${side} cancels a ${from} reservation with actor, reason, audit and one event (Unicode reason)`, async () => {
      const h = await harness(from);
      try {
        const reason = "ગાડી બગડી ગઈ — vehicle broke down 🚚";
        const r = await h.post(user, { reason });
        assert.equal(r.status, 200);
        assert.equal(r.cacheControl, "no-store");
        assert.equal(r.json["status"], "CANCELLED");
        assert.equal(r.json["version"], 2);
        assert.deepEqual(h.store.history, [
          { fromStatus: from, toStatus: "CANCELLED", actor: user, reason },
        ]);
        assert.deepEqual(
          h.store.audits.map((a) => a.action),
          ["reservation.cancel"],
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
          noShow: false,
          aggregateVersion: 2,
        });
        // The reason never reaches events or audit metadata (PRV-004).
        assert.ok(!JSON.stringify(h.store.outbox).includes("vehicle"));
        assert.ok(!JSON.stringify(h.store.audits).includes("vehicle"));
        assert.equal(h.store.audits[0]?.metadata?.["cancelledBy"], side);
      } finally {
        await h.close();
      }
    });
  }
}

test("Property 13: every successful release records its actor and exact reason, never in the event", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("RESERVED", "ACCEPTED"),
      fc.constantFrom(
        [NGO_USER, "NGO", NGO_ORG] as const,
        [DONOR_USER, "DONOR", DONOR_ORG] as const,
      ),
      fc
        .stringMatching(/^[A-Za-z0-9 -]{1,80}$/)
        .filter((value) => value.trim().length > 0),
      async (from, [actor, actingAs, organizationId], reason) => {
        const store: Store = {
          row: newRow(from),
          history: [],
          audits: [],
          outbox: [],
          denied: [],
        };
        const cancel = createCancel({
          unitOfWork: fakeUnitOfWork(store, {}),
        });
        await cancel({
          scope: createReservationTenantScope({
            reservationId: RESERVATION_ID,
            callerUserId: actor,
            actingAs,
            organizationId,
          }),
          reason,
        });

        assert.deepEqual(store.history, [
          { fromStatus: from, toStatus: "CANCELLED", actor, reason },
        ]);
        assert.equal(store.audits.length, 1);
        assert.ok(
          !JSON.stringify(store.audits).includes(JSON.stringify(reason)),
        );
        assert.equal(store.outbox.length, 1);
        assert.ok(
          !JSON.stringify(store.outbox).includes(JSON.stringify(reason)),
        );
      },
    ),
    { numRuns: 30 },
  );
});

test("Property 14: concurrent in-memory cancellations produce exactly one guarded transition", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("RESERVED", "ACCEPTED"),
      fc.uuid(),
      async (from, callerUserId) => {
        const row: {
          -readonly [
            Key in keyof CancelReservationRow
          ]: CancelReservationRow[Key];
        } = newRow(from);
        const history: unknown[] = [];
        const audits: unknown[] = [];
        const events: EventEnvelope[] = [];
        const unitOfWork: CancelUnitOfWork = {
          run: (work) =>
            work({
              repositories: {
                reservations: {
                  findById: async () => ({ ...row }),
                  cancel: async (_scope, _id, options) => {
                    if (
                      row.status !== "RESERVED" &&
                      row.status !== "ACCEPTED"
                    ) {
                      return 0;
                    }
                    if (!options?.allowedFrom?.includes(row.status)) return 0;
                    row.status = "CANCELLED";
                    row.version += 1;
                    return 1;
                  },
                },
                statusHistory: {
                  append: async (_scope, _id, entry) => {
                    history.push(entry);
                  },
                },
              },
              audit: {
                record: async (entry) => {
                  audits.push(entry);
                },
              },
              outbox: {
                add: async (event) => {
                  events.push(event);
                },
              },
            }),
        };
        const cancel = createCancel({ unitOfWork });
        const scope = (suffix: string) =>
          createReservationTenantScope({
            reservationId: RESERVATION_ID,
            callerUserId: `${callerUserId}-${suffix}`,
            actingAs: suffix === "a" ? "NGO" : "DONOR",
            organizationId: suffix === "a" ? NGO_ORG : DONOR_ORG,
          });
        const outcomes = await Promise.allSettled([
          cancel({ scope: scope("a"), reason: "first" }),
          cancel({ scope: scope("b"), reason: "second" }),
        ]);
        assert.equal(
          outcomes.filter((result) => result.status === "fulfilled").length,
          1,
        );
        const rejected = outcomes.find(
          (result) => result.status === "rejected",
        );
        assert.ok(rejected && rejected.status === "rejected");
        assert.ok(rejected.reason instanceof AppError);
        assert.equal(rejected.reason.code, "INVALID_STATE_TRANSITION");
        assert.equal(row.status, "CANCELLED");
        assert.equal(history.length, 1);
        assert.equal(audits.length, 1);
        assert.equal(events.length, 1);
      },
    ),
    { numRuns: 20 },
  );
});

test("FR-042: cancelling a terminal reservation is 409 INVALID_STATE_TRANSITION and writes nothing", async () => {
  for (const status of ["CANCELLED", "EXPIRED", "REJECTED", "NO_SHOW"]) {
    const h = await harness(status);
    try {
      const r = await h.post(NGO_USER, { reason: "x" });
      assert.equal(r.status, 409, status);
      assert.equal(r.json["error"].code, "INVALID_STATE_TRANSITION");
      assert.equal(r.cacheControl, "no-store");
      assert.equal(h.store.history.length, 0);
      assert.equal(h.store.audits.length, 0);
      assert.equal(h.store.outbox.length, 0);
    } finally {
      await h.close();
    }
  }
});

test("FR-044: a lost race (zero rows affected) is 409 INVALID_STATE_TRANSITION and writes nothing", async () => {
  const h = await harness("RESERVED", { loseRace: true });
  try {
    const r = await h.post(DONOR_USER, { reason: "late" });
    assert.equal(r.status, 409);
    assert.equal(r.json["error"].code, "INVALID_STATE_TRANSITION");
    assert.equal(h.store.history.length, 0);
    assert.equal(h.store.outbox.length, 0);
  } finally {
    await h.close();
  }
});

test("a second cancel after the first succeeded is 409", async () => {
  const h = await harness("ACCEPTED", { mode: "DELIVERY_PARTNER" });
  try {
    assert.equal((await h.post(NGO_USER, { reason: "a" })).status, 200);
    const second = await h.post(DONOR_USER, { reason: "b" });
    assert.equal(second.status, 409);
    assert.equal(h.store.outbox.length, 1);
  } finally {
    await h.close();
  }
});

test("a caller on neither side is 404 with a DENIED audit, and a Platform_Admin is 403", async () => {
  const h = await harness();
  try {
    const outsider = await h.post(OUTSIDER, { reason: "x" });
    assert.equal(outsider.status, 404);
    assert.deepEqual(h.store.denied, ["access.denied"]);
    const admin = await h.post(ADMIN_USER, { reason: "x" });
    assert.equal(admin.status, 403);
    assert.equal(h.store.row.status, "RESERVED");
    assert.equal(h.store.outbox.length, 0);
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
    assert.equal(h.store.row.status, "RESERVED");
    assert.equal(h.store.history.length, 0);
  } finally {
    await h.close();
  }
});
