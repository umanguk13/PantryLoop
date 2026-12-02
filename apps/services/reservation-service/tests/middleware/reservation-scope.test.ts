import assert from "node:assert/strict";
import { test } from "node:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import {
  callerAuthentication,
  type AccountContext,
} from "../../src/modules/reservation/presentation/middleware/account-status.middleware.ts";
import {
  reservationScopeOf,
  resolveReservationScope,
  type ReservationParties,
} from "../../src/modules/reservation/presentation/middleware/reservation-scope.middleware.ts";
import { StubOrganizationServiceClient } from "../../src/modules/reservation/infrastructure/clients/organization-service-client.ts";
import type { EligibilitySnapshot } from "../../src/modules/reservation/infrastructure/clients/organization-service-client.ts";
import type { AuditEntry } from "../../src/modules/reservation/infrastructure/prisma/unit-of-work.ts";

const RESERVATION = "11111111-1111-4111-8111-111111111111";
const NGO_ORG = "22222222-2222-4222-8222-222222222222";
const DONOR_ORG = "33333333-3333-4333-8333-333333333333";
const NGO_USER = "00000000-0000-4000-8000-0000000000a1";
const DONOR_USER = "00000000-0000-4000-8000-0000000000b1";
const STRANGER = "00000000-0000-4000-8000-0000000000c1";
const ADMIN = "00000000-0000-4000-8000-0000000000d1";
const BOTH = "00000000-0000-4000-8000-0000000000e1";

const PARTIES: ReservationParties = {
  reservationId: RESERVATION,
  ngoOrganizationId: NGO_ORG,
  donorOrganizationId: DONOR_ORG,
};

function snapshot(
  organizationId: string,
  type: "DONOR" | "NGO",
  members: Record<string, string>,
): (userId: string) => EligibilitySnapshot {
  return (userId) => ({
    organizationId,
    organizationType: type,
    verificationStatus: "VERIFIED",
    callerMembership:
      members[userId] === undefined
        ? null
        : { active: true, role: members[userId] },
    capabilityVersion: 1,
    serviceAreas: [],
    aggregateVersion: 1,
  });
}

/**
 * The stub derives membership from one snapshot per organization, so a per-user fake is simpler here: a
 * checker built over a membership table, using the real stub's result shape.
 */
function membershipTable(table: Record<string, readonly string[]>) {
  const calls: { organizationId: string; userId: string }[] = [];
  let failWith: Error | undefined;
  return {
    calls,
    fail: (error: Error | undefined) => {
      failWith = error;
    },
    checker: {
      checkMembership: (organizationId: string, userId: string) => {
        calls.push({ organizationId, userId });
        if (failWith !== undefined) return Promise.reject(failWith);
        return Promise.resolve({
          organizationId,
          userId,
          active: table[organizationId]?.includes(userId) === true,
          role: "ADMIN",
          organizationStatus: "VERIFIED",
        });
      },
    },
  };
}

async function harness(options: { parties?: ReservationParties | null } = {}) {
  const auth = await TestAuthProvider.create();
  const accounts = new Map<string, AccountContext>([
    [ADMIN, { accountStatus: "ACTIVE", platformRoles: ["PLATFORM_ADMIN"] }],
  ]);
  const members = membershipTable({
    [NGO_ORG]: [NGO_USER, BOTH],
    [DONOR_ORG]: [DONOR_USER, BOTH],
  });
  const audits: AuditEntry[] = [];
  let auditFails = false;
  let lookupFails = false;
  const parties = "parties" in options ? options.parties : PARTIES;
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
        getAccountContext: (userId) =>
          Promise.resolve(
            accounts.get(userId) ?? {
              accountStatus: "ACTIVE",
              platformRoles: [],
            },
          ),
      },
    }),
    resolveReservationScope({
      reservations: {
        findParties: (id) =>
          lookupFails
            ? Promise.reject(new Error("db down"))
            : Promise.resolve(
                parties !== null && parties?.reservationId === id
                  ? parties
                  : null,
              ),
      },
      organizations: members.checker,
      audit: {
        record: (entry) => {
          if (auditFails) return Promise.reject(new Error("audit down"));
          audits.push(entry);
          return Promise.resolve();
        },
      },
    }),
    (_req, res) => {
      const scope = reservationScopeOf(res);
      res.json({ scope });
    },
  );
  app.use(errorHandler(logger));
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const call = async (userId: string, id = RESERVATION) => {
    const token = await auth.issueToken({ sub: userId });
    const res = await fetch(
      `http://127.0.0.1:${port}/api/v1/reservations/${id}`,
      {
        headers: { authorization: `Bearer ${token}` },
      },
    );
    return { status: res.status, text: await res.text() };
  };
  return {
    call,
    audits,
    members,
    setAuditFails: (v: boolean) => {
      auditFails = v;
    },
    setLookupFails: (v: boolean) => {
      lookupFails = v;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

type ScopeBody = {
  scope: {
    actingAs: string;
    organizationId: string;
    reservationId: string;
    callerUserId: string;
  };
};

test("SEC-003: an NGO member acts as NGO with the NGO organization", async () => {
  const h = await harness();
  try {
    const r = await h.call(NGO_USER);
    assert.equal(r.status, 200, r.text);
    const { scope } = JSON.parse(r.text) as ScopeBody;
    assert.equal(scope.actingAs, "NGO");
    assert.equal(scope.organizationId, NGO_ORG);
    assert.equal(scope.reservationId, RESERVATION);
    assert.equal(scope.callerUserId, NGO_USER);
    assert.equal(h.audits.length, 0);
  } finally {
    await h.close();
  }
});

test("FR-070: a donor member acts as DONOR with the donor organization, not the NGO side", async () => {
  const h = await harness();
  try {
    const r = await h.call(DONOR_USER);
    assert.equal(r.status, 200, r.text);
    const { scope } = JSON.parse(r.text) as ScopeBody;
    assert.equal(scope.actingAs, "DONOR");
    assert.equal(scope.organizationId, DONOR_ORG);
    // Both organizations are checked for the caller.
    assert.deepEqual(
      h.members.calls.map((c) => c.organizationId).sort(),
      [DONOR_ORG, NGO_ORG].sort(),
    );
  } finally {
    await h.close();
  }
});

test("SEC-004: a caller on neither side gets 404 NOT_FOUND and a DENIED audit, never 403", async () => {
  const h = await harness();
  try {
    const stranger = await h.call(STRANGER);
    assert.equal(stranger.status, 404);
    assert.match(stranger.text, /NOT_FOUND/);
    assert.equal(h.audits.length, 1);
    assert.equal(h.audits[0]?.outcome, "DENIED");
    assert.equal(h.audits[0]?.action, "access.denied");
    assert.equal(h.audits[0]?.actor, STRANGER);
    assert.equal(h.audits[0]?.resource, `reservation:${RESERVATION}`);

    // Indistinguishable from a reservation that does not exist.
    const missing = await h.call(
      STRANGER,
      "44444444-4444-4444-8444-444444444444",
    );
    assert.equal(missing.status, 404);
    assert.equal(
      missing.text.replace(/"correlationId":"[^"]*"/, ""),
      stranger.text.replace(/"correlationId":"[^"]*"/, ""),
    );
    assert.equal(h.audits.length, 2);
  } finally {
    await h.close();
  }
});

test("a malformed reservation id gives 404 without an organization call", async () => {
  const h = await harness();
  try {
    const r = await h.call(NGO_USER, "not-a-uuid");
    assert.equal(r.status, 404);
    assert.equal(h.members.calls.length, 0);
    assert.equal(h.audits.length, 1);
  } finally {
    await h.close();
  }
});

test("a caller on both sides is denied with 404 (ambiguous party)", async () => {
  const h = await harness();
  try {
    const r = await h.call(BOTH);
    assert.equal(r.status, 404);
    assert.equal(h.audits[0]?.outcome, "DENIED");
  } finally {
    await h.close();
  }
});

test("Platform_Admin resolves as PLATFORM_ADMIN without membership calls; a missing reservation is still 404", async () => {
  const h = await harness();
  try {
    const r = await h.call(ADMIN);
    assert.equal(r.status, 200, r.text);
    assert.equal(
      (JSON.parse(r.text) as ScopeBody).scope.actingAs,
      "PLATFORM_ADMIN",
    );
    assert.equal(h.members.calls.length, 0);
    const missing = await h.call(ADMIN, "44444444-4444-4444-8444-444444444444");
    assert.equal(missing.status, 404);
  } finally {
    await h.close();
  }
});

test("FS-014: membership or lookup failure fails closed with 503 and no scope", async () => {
  const h = await harness();
  try {
    h.members.fail(new Error("org down"));
    const a = await h.call(NGO_USER);
    assert.equal(a.status, 503);
    assert.match(a.text, /UPSTREAM_UNAVAILABLE/);
    assert.doesNotMatch(a.text, /org down/);
    h.members.fail(undefined);
    h.setLookupFails(true);
    const b = await h.call(NGO_USER);
    assert.equal(b.status, 503);
    assert.equal(h.audits.length, 0);
  } finally {
    await h.close();
  }
});

test("a failing audit write does not change the 404 response", async () => {
  const h = await harness();
  try {
    h.setAuditFails(true);
    const r = await h.call(STRANGER);
    assert.equal(r.status, 404);
  } finally {
    await h.close();
  }
});

test("StubOrganizationServiceClient.checkMembership reflects the caller membership and unknown organizations", async () => {
  const stub = new StubOrganizationServiceClient([
    snapshot(NGO_ORG, "NGO", { [NGO_USER]: "NGO_ADMIN" })(NGO_USER),
  ]);
  const active = await stub.checkMembership(NGO_ORG, NGO_USER);
  assert.equal(active.active, true);
  assert.equal(active.role, "NGO_ADMIN");
  const unknown = await stub.checkMembership(DONOR_ORG, NGO_USER);
  assert.equal(unknown.active, false);
  stub.setUnavailable(true);
  await assert.rejects(stub.checkMembership(NGO_ORG, NGO_USER), {
    code: "UPSTREAM_UNAVAILABLE",
  });
});
