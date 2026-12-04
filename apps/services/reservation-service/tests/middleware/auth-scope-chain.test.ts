import assert from "node:assert/strict";
import { test } from "node:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  InMemoryServiceIdentityVerifier,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import fc from "fast-check";
import {
  callerAuthentication,
  type AccountContext,
} from "../../src/modules/reservation/presentation/middleware/account-status.middleware.ts";
import {
  reservationScopeOf,
  resolveReservationScope,
  type ReservationParties,
} from "../../src/modules/reservation/presentation/middleware/reservation-scope.middleware.ts";
import {
  createInternalAuth,
  INTERNAL_SCOPES,
} from "../../src/modules/reservation/presentation/middleware/internal-auth.middleware.ts";
import type { AuditEntry } from "../../src/modules/reservation/infrastructure/prisma/unit-of-work.ts";

// AC-017 / SEC-001..SEC-005 / FS-001..FS-005: callerAuthentication -> resolveReservationScope over HTTP.

const R1 = "11111111-1111-4111-8111-111111111111";
const R2 = "11111111-1111-4111-8111-222222222222";
const ORG_A = "22222222-2222-4222-8222-222222222222";
const ORG_B = "33333333-3333-4333-8333-333333333333";
const USER_A = "00000000-0000-4000-8000-0000000000a1";
const USER_B = "00000000-0000-4000-8000-0000000000b1";
const OUTSIDER = "00000000-0000-4000-8000-0000000000c1";
const DISABLED_MEMBER = "00000000-0000-4000-8000-0000000000f1";

// R1: A is the NGO, B is the donor. R2: roles swapped, B is the NGO and A is the donor.
const PARTIES: Record<string, ReservationParties> = {
  [R1]: {
    reservationId: R1,
    ngoOrganizationId: ORG_A,
    donorOrganizationId: ORG_B,
  },
  [R2]: {
    reservationId: R2,
    ngoOrganizationId: ORG_B,
    donorOrganizationId: ORG_A,
  },
};

const MEMBERS: Record<string, readonly string[]> = {
  [ORG_A]: [USER_A, DISABLED_MEMBER],
  [ORG_B]: [USER_B],
};

async function harness() {
  const auth = await TestAuthProvider.create();
  const verifier = new InMemoryServiceIdentityVerifier(() => 1_000);
  verifier.issue("svc-good", {
    caller: "donation-service",
    audience: "reservation-service",
    scopes: [INTERNAL_SCOPES.readSnapshot],
    expiresAt: 5_000,
  });
  const lookups: string[] = [];
  const membershipCalls: string[] = [];
  const audits: AuditEntry[] = [];
  const logger = createLogger({
    service: "reservation-service",
    level: "error",
    write: () => undefined,
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.get(
    "/api/v1/reservations/:id",
    ...callerAuthentication({
      authProvider: auth,
      accounts: {
        getAccountContext: (userId): Promise<AccountContext> =>
          Promise.resolve({
            accountStatus: userId === DISABLED_MEMBER ? "DISABLED" : "ACTIVE",
            platformRoles: [],
          }),
      },
    }),
    resolveReservationScope({
      reservations: {
        findParties: (id) => {
          lookups.push(id);
          return Promise.resolve(PARTIES[id] ?? null);
        },
      },
      organizations: {
        checkMembership: (organizationId, userId) => {
          membershipCalls.push(`${organizationId}:${userId}`);
          return Promise.resolve({
            organizationId,
            userId,
            active: MEMBERS[organizationId]?.includes(userId) === true,
            role: "ADMIN",
            organizationStatus: "VERIFIED",
          });
        },
      },
      audit: {
        record: (entry) => {
          audits.push(entry);
          return Promise.resolve();
        },
      },
    }),
    (_req, res) => {
      res.json({ scope: reservationScopeOf(res), secret: "data" });
    },
  );
  app.get(
    "/internal/v1/ping",
    createInternalAuth({ verifier }).requireScopes(
      INTERNAL_SCOPES.readSnapshot,
    ),
    (_req, res) => {
      res.json({ secret: "data" });
    },
  );
  app.use(errorHandler(logger));
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
    return { status: res.status, text: await res.text() };
  };
  const asUser = async (
    sub: string,
    id: string,
    options: Parameters<TestAuthProvider["issueToken"]>[0] = {},
  ) =>
    get(`/api/v1/reservations/${id}`, {
      authorization: `Bearer ${await auth.issueToken({ sub, ...options })}`,
    });
  return {
    get,
    asUser,
    auth,
    lookups,
    membershipCalls,
    audits,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

type Scoped = { scope: { actingAs: string; organizationId: string } };

test("FS-001/FS-002: missing, wrong-role and expired tokens stop before any lookup, membership call or audit", async () => {
  const h = await harness();
  try {
    const path = `/api/v1/reservations/${R1}`;
    const missing = await h.get(path);
    assert.equal(missing.status, 401);
    assert.match(missing.text, /UNAUTHENTICATED/);

    const wrongRole = await h.asUser(USER_A, R1, { role: "anon" });
    assert.equal(wrongRole.status, 401);
    assert.match(wrongRole.text, /UNAUTHENTICATED/);

    const expired = await h.asUser(USER_A, R1, {
      issuedAt: 1_000,
      expiresAt: 2_000,
    });
    assert.equal(expired.status, 401);
    assert.match(expired.text, /TOKEN_EXPIRED/);

    for (const r of [missing, wrongRole, expired]) {
      assert.doesNotMatch(r.text, /secret/);
    }
    assert.deepEqual(h.lookups, []);
    assert.deepEqual(h.membershipCalls, []);
    assert.deepEqual(h.audits, []);
  } finally {
    await h.close();
  }
});

test("FS-003: a disabled account that is a real member gets 403 FORBIDDEN, not 404, with no scope work", async () => {
  const h = await harness();
  try {
    const r = await h.asUser(DISABLED_MEMBER, R1);
    assert.equal(r.status, 403);
    assert.match(r.text, /FORBIDDEN/);
    assert.doesNotMatch(r.text, /secret/);
    assert.deepEqual(h.lookups, []);
    assert.deepEqual(h.membershipCalls, []);
    assert.deepEqual(h.audits, []);
  } finally {
    await h.close();
  }
});

test("AC-017/FS-005: an outsider gets 404 NOT_FOUND and one DENIED audit, identical to a missing reservation", async () => {
  const h = await harness();
  try {
    const denied = await h.asUser(OUTSIDER, R1);
    assert.equal(denied.status, 404);
    assert.match(denied.text, /NOT_FOUND/);
    assert.doesNotMatch(denied.text, /secret/);
    assert.equal(h.audits.length, 1);
    assert.equal(h.audits[0]?.outcome, "DENIED");
    assert.equal(h.audits[0]?.actor, OUTSIDER);
    assert.equal(h.audits[0]?.resource, `reservation:${R1}`);

    const missing = await h.asUser(
      OUTSIDER,
      "44444444-4444-4444-8444-444444444444",
    );
    assert.equal(missing.status, 404);
    const strip = (t: string) => t.replace(/"correlationId":"[^"]*"/, "");
    assert.equal(strip(missing.text), strip(denied.text));
  } finally {
    await h.close();
  }
});

test("SEC-003/SEC-004: each side only acts as its own side, and sides follow the reservation, not the user", async () => {
  const h = await harness();
  try {
    // Organization A is NGO on R1 and donor on R2.
    const aOnR1 = JSON.parse((await h.asUser(USER_A, R1)).text) as Scoped;
    assert.equal(aOnR1.scope.actingAs, "NGO");
    assert.equal(aOnR1.scope.organizationId, ORG_A);
    const aOnR2 = JSON.parse((await h.asUser(USER_A, R2)).text) as Scoped;
    assert.equal(aOnR2.scope.actingAs, "DONOR");
    assert.equal(aOnR2.scope.organizationId, ORG_A);

    // Organization B is the donor on R1 and the NGO on R2.
    const bOnR1 = JSON.parse((await h.asUser(USER_B, R1)).text) as Scoped;
    assert.equal(bOnR1.scope.actingAs, "DONOR");
    assert.equal(bOnR1.scope.organizationId, ORG_B);
    const bOnR2 = JSON.parse((await h.asUser(USER_B, R2)).text) as Scoped;
    assert.equal(bOnR2.scope.actingAs, "NGO");
    assert.equal(bOnR2.scope.organizationId, ORG_B);
    assert.equal(h.audits.length, 0);
  } finally {
    await h.close();
  }
});

test("Property 20: generated reservations remain scoped to the caller's membership side", async () => {
  const h = await harness();
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.uuid(),
        fc.uuid(),
        fc.uuid(),
        fc.uuid(),
        async (reservationId, ngoOrg, donorOrg, ngoUser, outsider) => {
          fc.pre(ngoOrg !== donorOrg && ngoUser !== outsider);
          PARTIES[reservationId] = {
            reservationId,
            ngoOrganizationId: ngoOrg,
            donorOrganizationId: donorOrg,
          };
          MEMBERS[ngoOrg] = [ngoUser];
          MEMBERS[donorOrg] = [];

          const member = await h.asUser(ngoUser, reservationId);
          assert.equal(member.status, 200);
          const memberScope = JSON.parse(member.text) as Scoped;
          assert.equal(memberScope.scope.actingAs, "NGO");
          assert.equal(memberScope.scope.organizationId, ngoOrg);

          const outsiderResult = await h.asUser(outsider, reservationId);
          assert.equal(outsiderResult.status, 404);
          assert.doesNotMatch(outsiderResult.text, /secret/);
        },
      ),
      { numRuns: 8 },
    );
  } finally {
    await h.close();
  }
});

test("SEC-005/FS-015: a user token on an internal route is 403, and a service token on a user route is 401", async () => {
  const h = await harness();
  try {
    const userToken = await h.auth.issueToken({ sub: USER_A });
    const onInternal = await h.get("/internal/v1/ping", {
      authorization: `Bearer ${userToken}`,
    });
    assert.equal(onInternal.status, 403);
    assert.doesNotMatch(onInternal.text, /secret/);

    const serviceOk = await h.get("/internal/v1/ping", {
      authorization: "Bearer svc-good",
    });
    assert.equal(serviceOk.status, 200);

    const onUserRoute = await h.get(`/api/v1/reservations/${R1}`, {
      authorization: "Bearer svc-good",
    });
    assert.equal(onUserRoute.status, 401);
    assert.doesNotMatch(onUserRoute.text, /secret/);
    assert.deepEqual(h.lookups, []);
  } finally {
    await h.close();
  }
});
