import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import { findPrivateData, type EventEnvelope } from "@pantryloop/contracts";
import acceptedSchema from "@pantryloop/contracts/events/ReservationAccepted.v1.schema.json" with { type: "json" };
import {
  createAccept,
  type AcceptedReservationRecord,
  type AcceptTransactionContext,
  type AcceptUnitOfWork,
} from "../src/modules/reservation/application/accept.ts";
import { compilePayloadValidators } from "../src/modules/reservation/infrastructure/outbox/outbox-writer.ts";
import { createAcceptRouter } from "../src/modules/reservation/presentation/accept.router.ts";

// PL-007 task 9.1: AC-007, FR-030, FR-034, NFR-006. Real scope middleware and router, in-memory store.

const RES_DELIVERY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const RES_PICKUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const DONATION = "11111111-1111-4111-8111-111111111111";
const DONOR_ORG = "44444444-4444-4444-8444-444444444444";
const NGO_ORG = "22222222-2222-4222-8222-222222222222";
const NGO_USER = "00000000-0000-4000-8000-0000000000a1";
const DONOR_USER = "00000000-0000-4000-8000-0000000000d1";
const STRANGER = "00000000-0000-4000-8000-0000000000e1";

interface Probe {
  [key: string]: unknown;
  error: { code: string };
}

const validators = compilePayloadValidators({
  ReservationAccepted: acceptedSchema,
});

type Mutable = {
  -readonly [
    K in keyof AcceptedReservationRecord
  ]: AcceptedReservationRecord[K];
};

interface Store {
  reservations: Mutable[];
  history: { reservationId: string; from: string | null; to: string }[];
  audits: { action: string; metadata?: Record<string, unknown> }[];
  outbox: EventEnvelope[];
  idem: Map<
    string,
    { payloadHash: string; responseStatus: number; responseBody: unknown }
  >;
  denied: number;
}

const row = (
  id: string,
  fulfillmentMode: string,
  status = "RESERVED",
): Mutable => ({
  id,
  donationId: DONATION,
  donorOrganizationId: DONOR_ORG,
  ngoOrganizationId: NGO_ORG,
  fulfillmentMode,
  status,
  collectionDeadline: new Date("2030-01-01T10:00:00.000Z"),
  version: 1,
  createdAt: new Date("2029-01-01T10:00:00.000Z"),
});

function fakeUnitOfWork(
  store: Store,
  hooks: { beforeAccept?: () => void },
): AcceptUnitOfWork {
  return {
    async run<T>(work: (ctx: AcceptTransactionContext) => Promise<T>) {
      const saved = {
        reservations: store.reservations.map((r) => ({ ...r })),
        history: [...store.history],
        audits: [...store.audits],
        outbox: [...store.outbox],
        idem: new Map(store.idem),
      };
      const ctx: AcceptTransactionContext = {
        repositories: {
          reservations: {
            findById: (_scope, id) =>
              Promise.resolve(
                store.reservations.find((r) => r.id === id) ?? null,
              ),
            accept: (_scope, id, options) => {
              hooks.beforeAccept?.();
              const r = store.reservations.find(
                (x) =>
                  x.id === id &&
                  x.status === "RESERVED" &&
                  (options?.fulfillmentMode === undefined ||
                    x.fulfillmentMode === options.fulfillmentMode),
              );
              if (r === undefined) return Promise.resolve(0);
              r.status = "ACCEPTED";
              r.version += 1;
              return Promise.resolve(1);
            },
          },
          statusHistory: {
            append: (_scope, reservationId, entry) => {
              store.history.push({
                reservationId,
                from: entry.fromStatus,
                to: entry.toStatus,
              });
              return Promise.resolve();
            },
          },
          idempotency: {
            find: (userId, key) =>
              Promise.resolve(store.idem.get(`${userId}:${key}`) ?? null),
            insert: (record) => {
              store.idem.set(`${record.userId}:${record.key}`, record);
              return Promise.resolve(1);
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
        store.reservations = saved.reservations;
        store.history = saved.history;
        store.audits = saved.audits;
        store.outbox = saved.outbox;
        store.idem = saved.idem;
        throw error;
      }
    },
  };
}

async function harness(hooks: { beforeAccept?: () => void } = {}) {
  const auth = await TestAuthProvider.create();
  const store: Store = {
    reservations: [
      row(RES_DELIVERY, "DELIVERY_PARTNER"),
      row(RES_PICKUP, "NGO_SELF_PICKUP"),
    ],
    history: [],
    audits: [],
    outbox: [],
    idem: new Map(),
    denied: 0,
  };
  const members = new Map<string, string>([
    [NGO_USER, NGO_ORG],
    [DONOR_USER, DONOR_ORG],
  ]);
  const accept = createAccept({ unitOfWork: fakeUnitOfWork(store, hooks) });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createAcceptRouter({
      auth: {
        authProvider: auth,
        accounts: {
          getAccountContext: () =>
            Promise.resolve({ accountStatus: "ACTIVE", platformRoles: [] }),
        },
      },
      scope: {
        reservations: {
          findParties: (id) => {
            const r = store.reservations.find((x) => x.id === id);
            return Promise.resolve(
              r === undefined
                ? null
                : {
                    reservationId: r.id,
                    ngoOrganizationId: r.ngoOrganizationId,
                    donorOrganizationId: r.donorOrganizationId,
                  },
            );
          },
        },
        organizations: {
          checkMembership: (organizationId, userId) =>
            Promise.resolve({
              active: members.get(userId) === organizationId,
            } as never),
        },
        audit: {
          record: () => {
            store.denied += 1;
            return Promise.resolve();
          },
        },
      },
      accept,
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
    id: string,
    options: { user?: string; key?: string | null } = {},
  ) => {
    const headers: Record<string, string> = {
      authorization: `Bearer ${await auth.issueToken({ sub: options.user ?? NGO_USER })}`,
    };
    const key = options.key === undefined ? "key-1" : options.key;
    if (key !== null) headers["idempotency-key"] = key;
    const res = await fetch(
      `http://127.0.0.1:${port}/api/v1/reservations/${id}/accept`,
      { method: "POST", headers },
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

test("AC-007: NGO accepts a RESERVED delivery reservation: ACCEPTED, history, audit, one ReservationAccepted", async () => {
  const h = await harness();
  try {
    const r = await h.post(RES_DELIVERY);
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, "no-store");
    assert.equal(r.json["status"], "ACCEPTED");
    assert.equal(r.json["version"], 2);
    assert.deepEqual(h.store.history, [
      { reservationId: RES_DELIVERY, from: "RESERVED", to: "ACCEPTED" },
    ]);
    assert.equal(h.store.audits.length, 1);
    assert.equal(h.store.audits[0]?.action, "reservation.accept");
    assert.equal(h.store.outbox.length, 1);
    const event = h.store.outbox[0];
    assert.equal(event?.eventType, "ReservationAccepted");
    assert.equal(event?.payload["fulfillmentMode"], "DELIVERY_PARTNER");
    assert.equal(event?.payload["aggregateVersion"], 2);
    assert.deepEqual(findPrivateData(event?.payload), []);
    assert.equal(h.store.idem.size, 1);
  } finally {
    await h.close();
  }
});

test("NFR-006: same Idempotency-Key replays the stored response with no second write", async () => {
  const h = await harness();
  try {
    const first = await h.post(RES_DELIVERY);
    const second = await h.post(RES_DELIVERY);
    assert.equal(second.status, 200);
    assert.deepEqual(second.json, first.json);
    assert.equal(h.store.history.length, 1);
    assert.equal(h.store.outbox.length, 1);
    assert.equal(h.store.audits.length, 1);
  } finally {
    await h.close();
  }
});

test("NFR-006: same key on a different reservation is IDEMPOTENCY_KEY_REUSED; missing key is IDEMPOTENCY_KEY_REQUIRED", async () => {
  const h = await harness();
  try {
    await h.post(RES_DELIVERY);
    const reused = await h.post(RES_PICKUP);
    assert.equal(reused.status, 422);
    assert.equal(reused.json.error.code, "IDEMPOTENCY_KEY_REUSED");
    const missing = await h.post(RES_DELIVERY, { key: null });
    assert.equal(missing.status, 400);
    assert.equal(missing.json.error.code, "IDEMPOTENCY_KEY_REQUIRED");
  } finally {
    await h.close();
  }
});

test("FR-030: accepting a self-pickup reservation is INVALID_STATE_TRANSITION and writes nothing", async () => {
  const h = await harness();
  try {
    const r = await h.post(RES_PICKUP);
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, "INVALID_STATE_TRANSITION");
    assert.equal(h.store.reservations[1]?.status, "RESERVED");
    assert.equal(h.store.history.length, 0);
    assert.equal(h.store.outbox.length, 0);
    assert.equal(h.store.idem.size, 0);
  } finally {
    await h.close();
  }
});

test("FR-034: accepting a non-RESERVED reservation is 409 INVALID_STATE_TRANSITION", async () => {
  const h = await harness();
  try {
    const r0 = h.store.reservations[0];
    assert.ok(r0);
    r0.status = "CANCELLED";
    const r = await h.post(RES_DELIVERY, { key: "k2" });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, "INVALID_STATE_TRANSITION");
    assert.equal(h.store.outbox.length, 0);
  } finally {
    await h.close();
  }
});

test("lost race (guarded update affects 0 rows) maps to 409 and rolls back", async () => {
  // Another transaction wins between the read and the guarded update.
  const holder: { store?: Store } = {};
  const raced = await harness({
    beforeAccept: () => {
      const r = holder.store?.reservations[0];
      if (r) r.status = "EXPIRED";
    },
  });
  holder.store = raced.store;
  try {
    const r = await raced.post(RES_DELIVERY);
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, "INVALID_STATE_TRANSITION");
    assert.equal(raced.store.history.length, 0);
    assert.equal(raced.store.outbox.length, 0);
  } finally {
    await raced.close();
  }
});

test("donor side is FORBIDDEN; a non-party gets 404 and a DENIED audit", async () => {
  const h = await harness();
  try {
    const donor = await h.post(RES_DELIVERY, { user: DONOR_USER });
    assert.equal(donor.status, 403);
    assert.equal(donor.json.error.code, "FORBIDDEN");
    assert.equal(h.store.reservations[0]?.status, "RESERVED");

    const stranger = await h.post(RES_DELIVERY, { user: STRANGER, key: "k3" });
    assert.equal(stranger.status, 404);
    assert.equal(h.store.denied, 1);
    assert.equal(h.store.outbox.length, 0);
  } finally {
    await h.close();
  }
});
