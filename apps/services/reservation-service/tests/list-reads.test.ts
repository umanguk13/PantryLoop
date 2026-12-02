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
import { createListNoShowPatterns } from "../src/modules/reservation/application/list-no-show-patterns.ts";
import { createListReservations } from "../src/modules/reservation/application/list-reservations.ts";
import { createReadReservation } from "../src/modules/reservation/application/read-reservation.ts";
import type { ReservationListScope } from "../src/modules/reservation/domain/list-scope.ts";
import { createReadRouter } from "../src/modules/reservation/presentation/read.router.ts";

// PL-007 task 14.1 unit tests: FR-065, FR-070 to FR-072, FR-074, NFR-007. SQL behavior (scope filter,
// keyset order, pattern grouping) is covered against the real database in integration/reads.test.ts.

const NGO_ORG = "22222222-2222-4222-8222-222222222222";
const DONOR_ORG = "44444444-4444-4444-8444-444444444444";
const NGO_USER = "00000000-0000-4000-8000-0000000000a1";
const DONOR_USER = "00000000-0000-4000-8000-0000000000b2";
const ADMIN_USER = "00000000-0000-4000-8000-0000000000c3";
const OUTSIDER = "00000000-0000-4000-8000-0000000000d4";
const RESERVATION_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_ID = "55555555-5555-4555-8555-555555555555";

interface Call {
  actingAs: string;
  organizationId: string;
  take: number;
  hasAfter: boolean;
}

function row(i: number) {
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    donationId: "66666666-6666-4666-8666-666666666666",
    donorOrganizationId: DONOR_ORG,
    ngoOrganizationId: NGO_ORG,
    fulfillmentMode: "NGO_SELF_PICKUP",
    status: "RESERVED",
    collectionDeadline: new Date("2030-01-02T00:00:00.000Z"),
    version: 1,
    createdAt: new Date(Date.UTC(2030, 0, 1, 0, 0, 100 - i)),
  };
}

async function harness(options: { rows?: number; membershipDown?: boolean }) {
  const auth = await TestAuthProvider.create();
  const calls: Call[] = [];
  const denied: { resource: string; outcome: string }[] = [];
  const patternCalls: { minCount: number; take: number }[] = [];
  const allRows = Array.from({ length: options.rows ?? 5 }, (_, i) => row(i));
  const limits = { defaultLimit: 2, maxLimit: 3 };
  const reader = {
    listPage: (
      scope: ReservationListScope,
      query: { take: number; after?: unknown },
    ) => {
      calls.push({
        actingAs: scope.actingAs,
        organizationId: scope.organizationId,
        take: query.take,
        hasAfter: query.after !== undefined,
      });
      return Promise.resolve(allRows.slice(0, query.take));
    },
    findById: (
      scope: { reservationId: string; actingAs: string },
      id: string,
    ) =>
      Promise.resolve(
        id === RESERVATION_ID && scope.reservationId === id ? row(0) : null,
      ),
    listRepeatedByOrganization: (
      _access: unknown,
      query: { minCount: number; take: number },
    ) => {
      patternCalls.push(query);
      return Promise.resolve([
        {
          organizationId: NGO_ORG,
          noShowCount: 3,
          lastNoShowAt: new Date("2030-01-01T00:00:00.000Z"),
        },
      ]);
    },
  };
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createReadRouter({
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
      listReservations: createListReservations({ reader, limits }),
      readReservation: createReadReservation({ reader }),
      listNoShowPatterns: createListNoShowPatterns({ reader, limits }),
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
    patternCalls,
    get,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

const ngoQuery = `side=NGO&organizationId=${NGO_ORG}`;

test("FR-070: an NGO member lists as its own organization; page size defaults and nextCursor is set", async () => {
  const h = await harness({});
  try {
    const r = await h.get(NGO_USER, `/api/v1/reservations?${ngoQuery}`);
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, "no-store");
    assert.equal((r.json["items"] as unknown[]).length, 2);
    assert.equal(typeof r.json["nextCursor"], "string");
    assert.deepEqual(h.calls, [
      { actingAs: "NGO", organizationId: NGO_ORG, take: 3, hasAfter: false },
    ]);
  } finally {
    await h.close();
  }
});

test("FR-071: a donor member lists as the donor side", async () => {
  const h = await harness({});
  try {
    const r = await h.get(
      DONOR_USER,
      `/api/v1/reservations?side=DONOR&organizationId=${DONOR_ORG}`,
    );
    assert.equal(r.status, 200);
    assert.equal(h.calls[0]?.actingAs, "DONOR");
    assert.equal(h.calls[0]?.organizationId, DONOR_ORG);
  } finally {
    await h.close();
  }
});

test("FR-072: Platform_Admin lists without an organization", async () => {
  const h = await harness({});
  try {
    const r = await h.get(ADMIN_USER, "/api/v1/reservations");
    assert.equal(r.status, 200);
    assert.equal(h.calls[0]?.actingAs, "PLATFORM_ADMIN");
  } finally {
    await h.close();
  }
});

test("SEC-004: a non-member gets 404 and a DENIED audit, never rows; a missing side is 400", async () => {
  const h = await harness({});
  try {
    const r = await h.get(OUTSIDER, `/api/v1/reservations?${ngoQuery}`);
    assert.equal(r.status, 404);
    assert.equal(h.calls.length, 0);
    assert.deepEqual(h.denied, [
      { resource: `organization:${NGO_ORG}`, outcome: "DENIED" },
    ]);
    // The NGO user claiming the donor organization is also not a member.
    const cross = await h.get(
      NGO_USER,
      `/api/v1/reservations?side=NGO&organizationId=${DONOR_ORG}`,
    );
    assert.equal(cross.status, 404);
    const missing = await h.get(NGO_USER, "/api/v1/reservations");
    assert.equal(missing.status, 400);
    assert.equal(h.calls.length, 0);
  } finally {
    await h.close();
  }
});

test("a membership dependency failure fails closed with 503", async () => {
  const h = await harness({ membershipDown: true });
  try {
    const r = await h.get(NGO_USER, `/api/v1/reservations?${ngoQuery}`);
    assert.equal(r.status, 503);
    assert.equal(h.calls.length, 0);
  } finally {
    await h.close();
  }
});

test("FR-074, NFR-007: limit is clamped to the configured maximum; bad limit, cursor and params are 400", async () => {
  const h = await harness({ rows: 10 });
  try {
    const big = await h.get(
      NGO_USER,
      `/api/v1/reservations?${ngoQuery}&limit=500`,
    );
    assert.equal(big.status, 200);
    assert.equal((big.json["items"] as unknown[]).length, 3);
    assert.equal(h.calls[0]?.take, 4);
    for (const bad of [
      "limit=0",
      "limit=-1",
      "limit=abc",
      "cursor=%%%",
      "x=1",
    ]) {
      const r = await h.get(
        NGO_USER,
        `/api/v1/reservations?${ngoQuery}&${bad}`,
      );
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

test("FR-074: following nextCursor passes the keyset position; the last page has nextCursor null", async () => {
  const h = await harness({ rows: 2 });
  try {
    const first = await h.get(NGO_USER, `/api/v1/reservations?${ngoQuery}`);
    assert.equal(first.json["nextCursor"], null);
    const cursor = Buffer.from(
      JSON.stringify({ c: "2030-01-01T00:00:00.000Z", i: OTHER_ID }),
    ).toString("base64url");
    const next = await h.get(
      NGO_USER,
      `/api/v1/reservations?${ngoQuery}&cursor=${cursor}`,
    );
    assert.equal(next.status, 200);
    assert.equal(h.calls[1]?.hasAfter, true);
  } finally {
    await h.close();
  }
});

test("FR-070 to FR-072: read by id returns the view for a party and Platform_Admin; an outsider gets 404 and DENIED", async () => {
  const h = await harness({});
  try {
    for (const user of [NGO_USER, DONOR_USER, ADMIN_USER]) {
      const r = await h.get(user, `/api/v1/reservations/${RESERVATION_ID}`);
      assert.equal(r.status, 200, user);
      assert.equal(r.cacheControl, "no-store");
      assert.equal(r.json["id"], row(0).id);
    }
    const outsider = await h.get(
      OUTSIDER,
      `/api/v1/reservations/${RESERVATION_ID}`,
    );
    assert.equal(outsider.status, 404);
    const unknown = await h.get(NGO_USER, `/api/v1/reservations/${OTHER_ID}`);
    assert.equal(unknown.status, 404);
    assert.equal(h.denied.length, 2);
    assert.ok(h.denied.every((d) => d.outcome === "DENIED"));
  } finally {
    await h.close();
  }
});

test("FR-065: no-show patterns are Platform_Admin only, no-store, counts only, minCount defaults to 2", async () => {
  const h = await harness({});
  try {
    const denied = await h.get(
      NGO_USER,
      "/api/v1/reservations/no-show-patterns",
    );
    assert.equal(denied.status, 403);
    assert.equal(h.patternCalls.length, 0);

    const ok = await h.get(ADMIN_USER, "/api/v1/reservations/no-show-patterns");
    assert.equal(ok.status, 200);
    assert.equal(ok.cacheControl, "no-store");
    assert.deepEqual(ok.json, {
      items: [
        {
          organizationId: NGO_ORG,
          noShowCount: 3,
          lastNoShowAt: "2030-01-01T00:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
    assert.deepEqual(h.patternCalls, [{ minCount: 2, take: 3 }]);

    const custom = await h.get(
      ADMIN_USER,
      "/api/v1/reservations/no-show-patterns?minCount=5",
    );
    assert.equal(custom.status, 200);
    assert.equal(h.patternCalls[1]?.minCount, 5);
  } finally {
    await h.close();
  }
});
