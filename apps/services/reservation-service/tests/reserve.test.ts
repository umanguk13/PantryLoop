import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import { findPrivateData, type EventEnvelope } from "@pantryloop/contracts";
import reservedSchema from "@pantryloop/contracts/events/DonationReserved.v1.schema.json" with { type: "json" };
import {
  createReserve,
  type ReservationRecord,
  type ReserveTransactionContext,
  type ReserveUnitOfWork,
} from "../src/modules/reservation/application/reserve.ts";
import { StubDonationServiceClient } from "../src/modules/reservation/infrastructure/clients/donation-service-client.ts";
import {
  ELIGIBILITY_FAILED_CHECKS,
  StubMatchingServiceClient,
} from "../src/modules/reservation/infrastructure/clients/matching-service-client.ts";
import {
  StubOrganizationServiceClient,
  type EligibilitySnapshot,
} from "../src/modules/reservation/infrastructure/clients/organization-service-client.ts";
import { ELIGIBILITY_REASON_CODES } from "../src/modules/reservation/domain/eligibility-reason.ts";
import { compilePayloadValidators } from "../src/modules/reservation/infrastructure/outbox/outbox-writer.ts";
import { createReservationsRouter } from "../src/modules/reservation/presentation/reservations.router.ts";

// PL-007 task 7.1 unit tests: AC-001, AC-003, AC-004, AC-005, AC-006, AC-007 (reservability half),
// FR-004, FR-011, FR-013, FR-010. Stub clients and an in-memory transactional store with rollback.

const DONATION_ID = "11111111-1111-4111-8111-111111111111";
const DONOR_ORG = "44444444-4444-4444-8444-444444444444";
const NGO_ORG = "22222222-2222-4222-8222-222222222222";
const USER = "00000000-0000-4000-8000-0000000000a1";

/** Loose view of a JSON response: success bodies and the error envelope. */
interface Probe {
  [key: string]: unknown;
  error: {
    code: string;
    details: { dependency?: string; reasonCode?: string };
  };
}

const validators = compilePayloadValidators({
  DonationReserved: reservedSchema,
});

interface Store {
  reservations: ReservationRecord[];
  history: { reservationId: string; toStatus: string; reason?: string }[];
  audits: { action: string; metadata?: Record<string, unknown> }[];
  outbox: EventEnvelope[];
  idem: Map<
    string,
    { payloadHash: string; responseStatus: number; responseBody: unknown }
  >;
}

const emptyStore = (): Store => ({
  reservations: [],
  history: [],
  audits: [],
  outbox: [],
  idem: new Map(),
});

/** Commit on success, restore on throw. Mirrors the real unit of work's all-or-nothing behavior. */
function fakeUnitOfWork(
  store: Store,
  hooks: { failInsert?: () => void; failOutbox?: () => void },
) {
  const uow: ReserveUnitOfWork = {
    async run<T>(work: (ctx: ReserveTransactionContext) => Promise<T>) {
      const saved = {
        reservations: [...store.reservations],
        history: [...store.history],
        audits: [...store.audits],
        outbox: [...store.outbox],
        idem: new Map(store.idem),
      };
      const ctx: ReserveTransactionContext = {
        repositories: {
          reservations: {
            insert: (_access, data) => {
              hooks.failInsert?.();
              if (
                store.reservations.some(
                  (r) =>
                    r.donationId === data.donationId &&
                    ["RESERVED", "ACCEPTED"].includes(r.status),
                )
              ) {
                throw Object.assign(new Error("unique"), { code: "P2002" });
              }
              const row: ReservationRecord = {
                id: randomUUID(),
                donationId: data.donationId,
                donorOrganizationId: data.donorOrganizationId,
                ngoOrganizationId: data.ngoOrganizationId,
                fulfillmentMode: data.fulfillmentMode,
                status: "RESERVED",
                collectionDeadline: data.collectionDeadline,
                version: 1,
                createdAt: new Date(),
              };
              store.reservations.push(row);
              return Promise.resolve(row);
            },
          },
          statusHistory: {
            append: (_access, reservationId, entry) => {
              store.history.push({
                reservationId,
                toStatus: entry.toStatus,
                ...(entry.reason === undefined ? {} : { reason: entry.reason }),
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
            hooks.failOutbox?.();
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
  return uow;
}

const orgSnapshot = (
  overrides: Partial<EligibilitySnapshot> = {},
): EligibilitySnapshot => ({
  organizationId: NGO_ORG,
  organizationType: "NGO",
  verificationStatus: "VERIFIED",
  callerMembership: { active: true, role: "NGO_ADMIN" },
  capabilityVersion: 1,
  serviceAreas: [],
  aggregateVersion: 1,
  ...overrides,
});

const donationSnapshot = (
  status = "PUBLISHED",
  quantity = 12,
  donationId = DONATION_ID,
) =>
  ({
    donationId,
    donorOrganizationId: DONOR_ORG,
    status,
    collectionDeadline: "2030-01-01T10:00:00.000Z",
    quantity,
    unit: "kg",
    aggregateVersion: 3,
  }) as never;

async function harness(
  options: {
    hooks?: { failInsert?: () => void; failOutbox?: () => void };
    quantity?: number;
    donationId?: string;
  } = {},
) {
  const auth = await TestAuthProvider.create();
  const store = emptyStore();
  const donation = new StubDonationServiceClient([
    donationSnapshot("PUBLISHED", options.quantity, options.donationId),
  ]);
  const organization = new StubOrganizationServiceClient([orgSnapshot()]);
  const matching = new StubMatchingServiceClient();
  const reserve = createReserve({
    unitOfWork: fakeUnitOfWork(store, options.hooks ?? {}),
    donation,
    organization,
    matching,
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createReservationsRouter({
      auth: {
        authProvider: auth,
        accounts: {
          getAccountContext: () =>
            Promise.resolve({ accountStatus: "ACTIVE", platformRoles: [] }),
        },
      },
      reserve,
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
    body: unknown,
    options: { key?: string | null; token?: boolean } = {},
  ) => {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (options.token !== false) {
      headers["authorization"] =
        `Bearer ${await auth.issueToken({ sub: USER })}`;
    }
    const key = options.key === undefined ? "key-1" : options.key;
    if (key !== null) headers["idempotency-key"] = key;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/reservations`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return {
      status: res.status,
      json: (await res.json()) as Probe,
    };
  };
  return {
    store,
    donation,
    organization,
    matching,
    post,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

const validBody = {
  donationId: DONATION_ID,
  organizationId: NGO_ORG,
  fulfillmentMode: "NGO_SELF_PICKUP",
};

const nothingWritten = (s: Store): void => {
  assert.equal(s.reservations.length, 0);
  assert.equal(s.history.length, 0);
  assert.equal(s.audits.length, 0);
  assert.equal(s.outbox.length, 0);
  assert.equal(s.idem.size, 0);
};

test("AC-001: valid request creates one RESERVED reservation with history, audit and one DonationReserved", async () => {
  const h = await harness();
  try {
    const r = await h.post(validBody);
    assert.equal(r.status, 201);
    assert.equal(r.json["status"], "RESERVED");
    assert.equal(r.json["donationId"], DONATION_ID);
    assert.equal(r.json["donorOrganizationId"], DONOR_ORG);
    assert.equal(r.json["ngoOrganizationId"], NGO_ORG);
    assert.equal(r.json["fulfillmentMode"], "NGO_SELF_PICKUP");
    assert.equal(h.store.reservations.length, 1);
    assert.deepEqual(
      h.store.history.map((x) => [x.toStatus, x.reason]),
      [["RESERVED", "created"]],
    );
    assert.deepEqual(
      h.store.audits.map((a) => a.action),
      ["reservation.create"],
    );
    assert.equal(h.store.outbox.length, 1);
    const event = h.store.outbox[0] as EventEnvelope;
    assert.equal(event.eventType, "DonationReserved");
    assert.equal(event.aggregateId, r.json["id"]);
    assert.deepEqual(Object.keys(event.payload as object).sort(), [
      "aggregateVersion",
      "donationId",
      "fulfillmentMode",
      "ngoOrganizationId",
      "occurredAt",
      "reservationId",
    ]);
    assert.equal(h.store.idem.size, 1);
  } finally {
    await h.close();
  }
});

test("Property 3: arbitrary donation quantities remain a whole-donation reservation", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 1_000_000 }),
      async (quantity) => {
        const h = await harness({ quantity });
        try {
          const result = await h.post(validBody);
          assert.equal(result.status, 201);
          assert.equal(h.store.reservations.length, 1);
          assert.equal(h.store.reservations[0]?.donationId, DONATION_ID);
          assert.equal(h.store.outbox.length, 1);
          assert.equal("quantity" in result.json, false);
          assert.equal(
            "quantity" in
              (h.store.outbox[0]?.payload as Record<string, unknown>),
            false,
          );
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 4 },
  );
});

test("Property 22: private dependency fields never enter reservation responses or events", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        address: fc.string(),
        contactEmail: fc.emailAddress(),
        privateLat: fc.double({
          min: -90,
          max: 90,
          noNaN: true,
          noDefaultInfinity: true,
        }),
      }),
      async (privateFields) => {
        const h = await harness();
        try {
          h.donation.set({
            ...(donationSnapshot() as Record<string, unknown>),
            ...privateFields,
          } as never);
          h.organization.set({
            ...orgSnapshot(),
            contactPhone: "+14155550123",
          } as never);
          const result = await h.post(validBody);
          assert.equal(result.status, 201);
          assert.deepEqual(findPrivateData(result.json), []);
          assert.deepEqual(
            findPrivateData(h.store.outbox.map((event) => event.payload)),
            [],
          );
          assert.deepEqual(findPrivateData(h.store.audits), []);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 5 },
  );
});

test("AC-003: replay with the same key returns the original response and writes nothing more", async () => {
  const h = await harness();
  try {
    const first = await h.post(validBody);
    const calls = h.donation.requestedDonationIds.length;
    const second = await h.post(validBody);
    assert.equal(second.status, 201);
    assert.deepEqual(second.json, first.json);
    assert.equal(h.store.reservations.length, 1);
    assert.equal(h.store.outbox.length, 1);
    assert.equal(h.store.audits.length, 1);
    assert.equal(
      h.donation.requestedDonationIds.length,
      calls,
      "no dependency call on replay",
    );
  } finally {
    await h.close();
  }
});

test("Property 1: generated idempotency keys replay exactly one reservation and one event", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.stringMatching(/^[A-Za-z0-9._-]{1,32}$/),
      async (key) => {
        const h = await harness();
        try {
          const first = await h.post(validBody, { key });
          const second = await h.post(validBody, { key });
          assert.equal(first.status, 201);
          assert.equal(second.status, 201);
          assert.deepEqual(second.json, first.json);
          assert.equal(h.store.reservations.length, 1);
          assert.equal(h.store.history.length, 1);
          assert.equal(h.store.audits.length, 1);
          assert.equal(h.store.outbox.length, 1);
          assert.equal(h.store.idem.size, 1);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 4 },
  );
});

test("Property 24: failed outbox insertion rolls back every reservation-side write", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("NGO_SELF_PICKUP", "DELIVERY_PARTNER"),
      fc.integer({ min: 1, max: 1_000_000 }),
      async (fulfillmentMode, quantity) => {
        const h = await harness({
          quantity,
          hooks: {
            failOutbox: () => {
              throw new Error("outbox unavailable");
            },
          },
        });
        try {
          const result = await h.post({ ...validBody, fulfillmentMode });
          assert.equal(result.status, 500);
          nothingWritten(h.store);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 5 },
  );
});

test("FR-010: same key with a different payload is 422 IDEMPOTENCY_KEY_REUSED and creates nothing new", async () => {
  const h = await harness();
  try {
    await h.post(validBody);
    const r = await h.post({
      ...validBody,
      fulfillmentMode: "DELIVERY_PARTNER",
    });
    assert.equal(r.status, 422);
    assert.equal(r.json["error"].code, "IDEMPOTENCY_KEY_REUSED");
    assert.equal(h.store.reservations.length, 1);
  } finally {
    await h.close();
  }
});

test("AC-004: missing Idempotency-Key is 400 IDEMPOTENCY_KEY_REQUIRED before any dependency call", async () => {
  const h = await harness();
  try {
    const r = await h.post(validBody, { key: null });
    assert.equal(r.status, 400);
    assert.equal(r.json["error"].code, "IDEMPOTENCY_KEY_REQUIRED");
    assert.deepEqual(h.donation.requestedDonationIds, []);
    nothingWritten(h.store);
  } finally {
    await h.close();
  }
});

test("unauthenticated request is 401 and calls nothing", async () => {
  const h = await harness();
  try {
    const r = await h.post(validBody, { token: false });
    assert.equal(r.status, 401);
    assert.deepEqual(h.donation.requestedDonationIds, []);
  } finally {
    await h.close();
  }
});

test("FR-004/FR-011: a quantity field, a missing or unknown mode, or extra fields are VALIDATION_FAILED", async () => {
  const h = await harness();
  try {
    const bad: unknown[] = [
      { ...validBody, quantity: 3 },
      { donationId: DONATION_ID, organizationId: NGO_ORG },
      { ...validBody, fulfillmentMode: "COURIER" },
      { ...validBody, donationId: "not-a-uuid" },
      { ...validBody, extra: true },
    ];
    for (const body of bad) {
      const r = await h.post(body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json["error"].code, "VALIDATION_FAILED");
    }
    assert.deepEqual(h.donation.requestedDonationIds, []);
    nothingWritten(h.store);
  } finally {
    await h.close();
  }
});

test("Property 7: arbitrary unsupported fulfillment modes are rejected before dependency calls", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc
        .string({ maxLength: 30 })
        .filter(
          (mode) => mode !== "NGO_SELF_PICKUP" && mode !== "DELIVERY_PARTNER",
        ),
      async (fulfillmentMode) => {
        const h = await harness();
        try {
          const result = await h.post({ ...validBody, fulfillmentMode });
          assert.equal(result.status, 400);
          assert.equal(result.json.error.code, "VALIDATION_FAILED");
          assert.deepEqual(h.donation.requestedDonationIds, []);
          nothingWritten(h.store);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 5 },
  );
});

test("AC-005/FR-005: each dependency outage is 503 UPSTREAM_UNAVAILABLE naming it, nothing written, and a retry with the same key succeeds", async () => {
  const h = await harness();
  try {
    const cases = [
      ["donation", h.donation],
      ["organization", h.organization],
      ["matching", h.matching],
    ] as const;
    for (const [name, client] of cases) {
      client.setUnavailable(true);
      const r = await h.post(validBody);
      assert.equal(r.status, 503, name);
      assert.equal(r.json["error"].code, "UPSTREAM_UNAVAILABLE");
      assert.equal(r.json["error"].details.dependency, name);
      nothingWritten(h.store);
      client.setUnavailable(false);
    }
    const retry = await h.post(validBody);
    assert.equal(retry.status, 201);
    assert.equal(h.store.reservations.length, 1);
  } finally {
    await h.close();
  }
});

test("Property 4: any generated dependency outage fails closed before writes", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("donation", "organization", "matching"),
      async (dependency) => {
        const h = await harness();
        try {
          h[dependency].setUnavailable(true);
          const result = await h.post(validBody);
          assert.equal(result.status, 503);
          assert.equal(result.json.error.code, "UPSTREAM_UNAVAILABLE");
          assert.equal(result.json.error.details.dependency, dependency);
          nothingWritten(h.store);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 5 },
  );
});

test("AC-006/FR-006: a failed mandatory check is 422 NOT_ELIGIBLE with its reason code and nothing is written", async () => {
  const h = await harness();
  try {
    h.matching.failFor(NGO_ORG, "SERVICE_AREA");
    const r = await h.post(validBody);
    assert.equal(r.status, 422);
    assert.equal(r.json["error"].code, "NOT_ELIGIBLE");
    assert.equal(r.json["error"].details.reasonCode, "SERVICE_AREA_INELIGIBLE");
    nothingWritten(h.store);
  } finally {
    await h.close();
  }
});

test("FR-013: unverified organization, inactive membership or non-NGO type is NOT_ELIGIBLE before Matching is called", async () => {
  const h = await harness();
  try {
    const variants: Partial<EligibilitySnapshot>[] = [
      { verificationStatus: "SUSPENDED" },
      { verificationStatus: "PENDING" },
      { callerMembership: null },
      { callerMembership: { active: false, role: "NGO_STAFF" } },
      { organizationType: "DONOR" },
    ];
    for (const variant of variants) {
      h.organization.set(orgSnapshot(variant));
      const r = await h.post(validBody);
      assert.equal(r.status, 422, JSON.stringify(variant));
      assert.equal(
        r.json["error"].details.reasonCode,
        "ORGANIZATION_NOT_ELIGIBLE",
      );
    }
    assert.equal(h.matching.evaluations.length, 0);
    nothingWritten(h.store);
  } finally {
    await h.close();
  }
});

test("Property 6: generated non-PUBLISHED statuses fail before eligibility evaluation", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(
        "PAUSED",
        "CANCELLED",
        "EXPIRED",
        "COMPLETED",
        "RESERVED",
      ),
      async (status) => {
        const h = await harness();
        try {
          h.donation.set(donationSnapshot(status));
          const result = await h.post(validBody);
          assert.equal(result.status, 409);
          assert.equal(result.json.error.code, "DONATION_NOT_RESERVABLE");
          assert.equal(h.matching.evaluations.length, 0);
          nothingWritten(h.store);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 5 },
  );
});

test("Property 5: every mandatory eligibility failure blocks reservation with its stable reason", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...ELIGIBILITY_FAILED_CHECKS),
      async (failedCheck) => {
        const h = await harness();
        try {
          h.matching.failFor(NGO_ORG, failedCheck);
          const result = await h.post(validBody);
          assert.equal(result.status, 422);
          assert.equal(result.json.error.code, "NOT_ELIGIBLE");
          assert.equal(
            result.json.error.details.reasonCode,
            ELIGIBILITY_REASON_CODES[failedCheck],
          );
          nothingWritten(h.store);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 5 },
  );
});

test("AC-007 (reservability half)/FR-007: any non-PUBLISHED donation is 409 DONATION_NOT_RESERVABLE", async () => {
  const h = await harness();
  try {
    for (const status of [
      "PAUSED",
      "CANCELLED",
      "EXPIRED",
      "COMPLETED",
      "RESERVED",
    ]) {
      h.donation.set(donationSnapshot(status));
      const r = await h.post(validBody, { key: `key-${status}` });
      assert.equal(r.status, 409, status);
      assert.equal(r.json["error"].code, "DONATION_NOT_RESERVABLE");
    }
    assert.equal(h.matching.evaluations.length, 0);
    nothingWritten(h.store);
  } finally {
    await h.close();
  }
});

test("FR-002/FR-003: a unique violation on insert is 409 DONATION_ALREADY_RESERVED and the loser leaves nothing behind", async () => {
  const h = await harness();
  try {
    const winner = await h.post(validBody, { key: "winner" });
    assert.equal(winner.status, 201);
    const loser = await h.post(validBody, { key: "loser" });
    assert.equal(loser.status, 409);
    assert.equal(loser.json["error"].code, "DONATION_ALREADY_RESERVED");
    assert.equal(h.store.reservations.length, 1);
    assert.equal(h.store.outbox.length, 1);
    assert.equal(h.store.idem.size, 1);
  } finally {
    await h.close();
  }
});

test("a 23505 raised by the driver is also mapped to DONATION_ALREADY_RESERVED", async () => {
  const h = await harness({
    hooks: {
      failInsert: () => {
        throw Object.assign(new Error("dup"), {
          cause: { originalCode: "23505" },
        });
      },
    },
  });
  try {
    const r = await h.post(validBody);
    assert.equal(r.status, 409);
    assert.equal(r.json["error"].code, "DONATION_ALREADY_RESERVED");
    nothingWritten(h.store);
  } finally {
    await h.close();
  }
});

test("Property 2: concurrent requests for one donation yield one reservation in the in-memory double", async () => {
  await fc.assert(
    fc.asyncProperty(fc.uuid(), async (donationId) => {
      const h = await harness({ donationId });
      try {
        const outcomes = await Promise.all([
          h.post({ ...validBody, donationId }, { key: "race-a" }),
          h.post({ ...validBody, donationId }, { key: "race-b" }),
        ]);
        assert.deepEqual(
          outcomes.map((outcome) => outcome.status).sort(),
          [201, 409],
        );
        assert.equal(
          outcomes.find((outcome) => outcome.status === 409)?.json.error.code,
          "DONATION_ALREADY_RESERVED",
        );
        assert.equal(
          h.store.reservations.filter((row) =>
            ["RESERVED", "ACCEPTED"].includes(row.status),
          ).length,
          1,
        );
        assert.equal(h.store.outbox.length, 1);
        assert.equal(h.store.history.length, 1);
        assert.equal(h.store.idem.size, 1);
      } finally {
        await h.close();
      }
    }),
    { numRuns: 4 },
  );
});
