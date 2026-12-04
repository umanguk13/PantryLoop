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
import { createReadStatusHistory } from "../src/modules/reservation/application/read-status-history.ts";
import { createHistoryRouter } from "../src/modules/reservation/presentation/history.router.ts";

// PL-007 task 14.2 unit tests: FR-072, FR-073, FR-074, PRV-004. SQL behavior is covered by the repository
// integration tests against the real database.

const NGO_ORG = "22222222-2222-4222-8222-222222222222";
const DONOR_ORG = "44444444-4444-4444-8444-444444444444";
const NGO_USER = "00000000-0000-4000-8000-0000000000a1";
const DONOR_USER = "00000000-0000-4000-8000-0000000000b2";
const ADMIN_USER = "00000000-0000-4000-8000-0000000000c3";
const OUTSIDER = "00000000-0000-4000-8000-0000000000d4";
const RESERVATION_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_ID = "55555555-5555-4555-8555-555555555555";

const TRANSITIONS: [string | null, string, string, string | null][] = [
  [null, "RESERVED", NGO_USER, null],
  ["RESERVED", "ACCEPTED", DONOR_USER, "Approved for pickup"],
  ["ACCEPTED", "CANCELLED", NGO_USER, "Vehicle broke down"],
];

function rows() {
  return TRANSITIONS.map(([from, to, actor, reason], i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    fromStatus: from,
    toStatus: to,
    actor,
    reason,
    occurredAt: new Date(Date.UTC(2030, 0, 1, 0, i, 0)),
  }));
}

type HistoryRow = ReturnType<typeof rows>[number];

async function harness(
  options: { membershipDown?: boolean; historyRows?: HistoryRow[] } = {},
) {
  const auth = await TestAuthProvider.create();
  const calls: { reservationId: string; take: number; hasAfter: boolean }[] =
    [];
  const denied: { resource: string; outcome: string }[] = [];
  const all = options.historyRows ?? rows();
  const reader = {
    listPageForReservation: (
      scope: { reservationId: string },
      reservationId: string,
      query: { take: number; after?: { occurredAt: Date; id: string } },
    ) => {
      calls.push({
        reservationId,
        take: query.take,
        hasAfter: query.after !== undefined,
      });
      assert.equal(scope.reservationId, reservationId);
      const after = query.after;
      const ordered = [...all].sort(
        (a, b) =>
          a.occurredAt.getTime() - b.occurredAt.getTime() ||
          a.id.localeCompare(b.id),
      );
      const rest =
        after === undefined
          ? ordered
          : ordered.filter(
              (r) =>
                r.occurredAt > after.occurredAt ||
                (r.occurredAt.getTime() === after.occurredAt.getTime() &&
                  r.id > after.id),
            );
      return Promise.resolve(rest.slice(0, query.take));
    },
  };
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createHistoryRouter({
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
          checkMembership: (organizationId: string, userId: string) => {
            if (options.membershipDown === true) {
              return Promise.reject(new Error("down"));
            }
            const active =
              (userId === NGO_USER && organizationId === NGO_ORG) ||
              (userId === DONOR_USER && organizationId === DONOR_ORG);
            return Promise.resolve({ active } as never);
          },
        },
        audit: {
          record: (entry) => {
            denied.push({ resource: entry.resource, outcome: entry.outcome });
            return Promise.resolve();
          },
        },
      },
      readStatusHistory: createReadStatusHistory({
        reader,
        limits: { defaultLimit: 2, maxLimit: 3 },
      }),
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
  const get = async (user: string, path: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: {
        authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
      },
    });
    return {
      status: res.status,
      cacheControl: res.headers.get("cache-control"),
      json: (await res.json()) as Record<string, unknown>,
    };
  };
  return {
    calls,
    denied,
    get,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

const path = `/api/v1/reservations/${RESERVATION_ID}/status-history`;

test("FR-073, PRV-004: both parties and Platform_Admin get ordered entries with all fields, no-store", async () => {
  const h = await harness();
  try {
    for (const user of [NGO_USER, DONOR_USER, ADMIN_USER]) {
      const r = await h.get(user, `${path}?limit=3`);
      assert.equal(r.status, 200, user);
      assert.equal(r.cacheControl, "no-store");
      assert.equal(r.json["nextCursor"], null);
      assert.deepEqual(r.json["items"], [
        {
          fromStatus: null,
          toStatus: "RESERVED",
          actor: NGO_USER,
          reason: null,
          occurredAt: "2030-01-01T00:00:00.000Z",
        },
        {
          fromStatus: "RESERVED",
          toStatus: "ACCEPTED",
          actor: DONOR_USER,
          reason: "Approved for pickup",
          occurredAt: "2030-01-01T00:01:00.000Z",
        },
        {
          fromStatus: "ACCEPTED",
          toStatus: "CANCELLED",
          actor: NGO_USER,
          reason: "Vehicle broke down",
          occurredAt: "2030-01-01T00:02:00.000Z",
        },
      ]);
    }
  } finally {
    await h.close();
  }
});

test("FR-074: pages follow nextCursor without gaps or repeats; bad limit, cursor and params are 400", async () => {
  const h = await harness();
  try {
    const first = await h.get(NGO_USER, path);
    assert.equal(first.status, 200);
    const firstItems = first.json["items"] as { toStatus: string }[];
    assert.deepEqual(
      firstItems.map((i) => i.toStatus),
      ["RESERVED", "ACCEPTED"],
    );
    assert.equal(typeof first.json["nextCursor"], "string");
    assert.equal(h.calls[0]?.take, 3);

    const second = await h.get(
      NGO_USER,
      `${path}?cursor=${String(first.json["nextCursor"])}`,
    );
    assert.deepEqual(
      (second.json["items"] as { toStatus: string }[]).map((i) => i.toStatus),
      ["CANCELLED"],
    );
    assert.equal(second.json["nextCursor"], null);
    assert.equal(h.calls[1]?.hasAfter, true);

    for (const bad of ["limit=0", "limit=abc", "cursor=%%%", "x=1"]) {
      const r = await h.get(NGO_USER, `${path}?${bad}`);
      assert.equal(r.status, 400, bad);
      assert.equal(
        (r.json["error"] as { code: string }).code,
        "VALIDATION_FAILED",
      );
    }
  } finally {
    await h.close();
  }
});

test("Property 21: generated transition histories page in complete chronological (timestamp, id) order", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          minute: fc.integer({ min: 0, max: 8 }),
          toStatus: fc.constantFrom("RESERVED", "ACCEPTED", "CANCELLED"),
          reason: fc.option(fc.string({ maxLength: 20 }), { nil: null }),
        }),
        { maxLength: 10 },
      ),
      async (generated) => {
        const historyRows = generated.map((item, index) => ({
          id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
          fromStatus: index === 0 ? null : "RESERVED",
          toStatus: item.toStatus,
          actor: NGO_USER,
          reason: item.reason,
          occurredAt: new Date(Date.UTC(2030, 0, 1, 0, item.minute)),
        }));
        const expected = [...historyRows]
          .sort(
            (a, b) =>
              a.occurredAt.getTime() - b.occurredAt.getTime() ||
              a.id.localeCompare(b.id),
          )
          .map(({ fromStatus, toStatus, actor, reason, occurredAt }) => ({
            fromStatus,
            toStatus,
            actor,
            reason,
            occurredAt: occurredAt.toISOString(),
          }));
        const h = await harness({ historyRows });
        try {
          const actual: unknown[] = [];
          let cursor: string | null = null;
          do {
            const query =
              cursor === null
                ? "?limit=2"
                : `?limit=2&cursor=${encodeURIComponent(cursor)}`;
            const result = await h.get(NGO_USER, `${path}${query}`);
            assert.equal(result.status, 200);
            actual.push(...(result.json["items"] as unknown[]));
            cursor = result.json["nextCursor"] as string | null;
          } while (cursor !== null);
          assert.deepEqual(actual, expected);
        } finally {
          await h.close();
        }
      },
    ),
    { numRuns: 5 },
  );
});

test("SEC-004: an outsider and an unknown reservation get 404 plus DENIED, never rows", async () => {
  const h = await harness();
  try {
    const outsider = await h.get(OUTSIDER, path);
    assert.equal(outsider.status, 404);
    const unknown = await h.get(
      NGO_USER,
      `/api/v1/reservations/${OTHER_ID}/status-history`,
    );
    assert.equal(unknown.status, 404);
    assert.equal(h.calls.length, 0);
    assert.ok(h.denied.length >= 1);
    assert.ok(h.denied.every((d) => d.outcome === "DENIED"));
  } finally {
    await h.close();
  }
});

test("a membership dependency failure fails closed with 503", async () => {
  const h = await harness({ membershipDown: true });
  try {
    const r = await h.get(NGO_USER, path);
    assert.equal(r.status, 503);
    assert.equal(h.calls.length, 0);
  } finally {
    await h.close();
  }
});
