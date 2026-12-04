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
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonorRole } from "../../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import type { AccountContext } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { requireDonorRole } from "../../src/modules/donation/presentation/middleware/require-donor-role.middleware.ts";
import {
  donorContextOf,
  tenantScopeMiddleware,
} from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";

const USER = "00000000-0000-4000-8000-000000000001";
const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

async function harness() {
  const auth = await TestAuthProvider.create();
  const org = new StubOrganizationContextClient();
  const denied: Record<string, unknown>[] = [];
  let account: AccountContext = { accountStatus: "ACTIVE", platformRoles: [] };
  const logger = createLogger({
    service: "donation-service",
    level: "error",
    write: () => undefined,
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.get(
    "/api/v1/donor-only",
    userTokenMiddleware(auth),
    accountStatusMiddleware({
      getAccountContext: () => Promise.resolve(account),
    }),
    tenantScopeMiddleware({
      organizationContext: org,
      audit: {
        recordDenied: (entry) => {
          denied.push({ ...entry });
          return Promise.resolve();
        },
      },
    }),
    requireDonorRole("DONOR_ADMIN", "DONOR_STAFF"),
    (_req, res) => {
      res.json({ role: donorContextOf(res)?.role, secret: "data" });
    },
  );
  app.use(errorHandler(logger));
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const call = async (headers: Record<string, string>) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/donor-only`, {
      headers,
    });
    return { status: res.status, text: await res.text() };
  };
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  const bearer = async (
    options: Parameters<TestAuthProvider["issueToken"]>[0] = {},
  ) => ({
    authorization: `Bearer ${await auth.issueToken({ sub: USER, ...options })}`,
    "x-active-organization-id": ORG_A,
  });
  return {
    auth,
    org,
    denied,
    call,
    close,
    bearer,
    setAccount: (a: AccountContext) => {
      account = a;
    },
  };
}

function member(role: DonorRole) {
  return {
    active: true,
    role,
    organizationStatus: "VERIFIED" as const,
  };
}

test("tokens with the wrong role claim, audience, signature or subject give 401 and no data", async () => {
  const h = await harness();
  try {
    h.org.setMembership(USER, ORG_A, member("DONOR_ADMIN"));
    const bad = [
      await h.bearer({ role: "anon" }),
      await h.bearer({ role: null }),
      await h.bearer({ audience: "some-other-audience" }),
      await h.bearer({ signWithUnpublishedKey: true }),
      await h.bearer({ sub: null }),
    ];
    for (const headers of bad) {
      const r = await h.call(headers);
      assert.equal(r.status, 401, r.text);
      assert.match(r.text, /UNAUTHENTICATED/);
      assert.doesNotMatch(r.text, /secret/);
    }
    assert.equal(h.denied.length, 0);
  } finally {
    await h.close();
  }
});

test("missing, expired and malformed tokens give 401 over HTTP", async () => {
  const h = await harness();
  try {
    const noToken = await h.call({ "x-active-organization-id": ORG_A });
    assert.equal(noToken.status, 401);
    assert.match(noToken.text, /UNAUTHENTICATED/);
    const expired = await h.call(
      await h.bearer({ issuedAt: 1_000, expiresAt: 2_000 }),
    );
    assert.equal(expired.status, 401);
    assert.match(expired.text, /TOKEN_EXPIRED/);
    const garbage = await h.call({
      authorization: "Bearer not-a-jwt",
      "x-active-organization-id": ORG_A,
    });
    assert.equal(garbage.status, 401);
    assert.doesNotMatch(garbage.text + expired.text, /secret/);
  } finally {
    await h.close();
  }
});

test("disabled account gets 403 FORBIDDEN over HTTP", async () => {
  const h = await harness();
  try {
    h.org.setMembership(USER, ORG_A, member("DONOR_ADMIN"));
    h.setAccount({ accountStatus: "DISABLED", platformRoles: [] });
    const r = await h.call(await h.bearer());
    assert.equal(r.status, 403);
    assert.match(r.text, /FORBIDDEN/);
    assert.doesNotMatch(r.text, /secret/);
  } finally {
    await h.close();
  }
});

test("cross-tenant organization id gives 404 NOT_FOUND and one DENIED audit entry", async () => {
  const h = await harness();
  try {
    h.org.setMembership(USER, ORG_A, member("DONOR_ADMIN"));
    const headers = {
      ...(await h.bearer()),
      "x-active-organization-id": ORG_B,
    };
    const r = await h.call(headers);
    assert.equal(r.status, 404);
    assert.match(r.text, /NOT_FOUND/);
    assert.doesNotMatch(r.text, /secret/);
    assert.doesNotMatch(r.text, new RegExp(ORG_B));
    assert.equal(h.denied.length, 1);
    assert.equal(h.denied[0]?.["actor"], USER);
    assert.equal(h.denied[0]?.["reasonCode"], "NO_ACTIVE_MEMBERSHIP");
  } finally {
    await h.close();
  }
});

test("role comes from the live membership, not from a token claim", async () => {
  const h = await harness();
  try {
    h.org.setMembership(USER, ORG_A, member("DONOR_STAFF"));
    const r = await h.call(
      await h.bearer({
        claims: { role: "DONOR_ADMIN", donor_role: "DONOR_ADMIN" },
      }),
    );
    // A non-"authenticated" role claim is not a valid user token.
    assert.equal(r.status, 401);
    const ok = await h.call(
      await h.bearer({ claims: { donor_role: "DONOR_ADMIN" } }),
    );
    assert.equal(ok.status, 200);
    assert.equal((JSON.parse(ok.text) as { role: string }).role, "DONOR_STAFF");
  } finally {
    await h.close();
  }
});

test("a member with a non-donor role is refused with 422 ORGANIZATION_TYPE_NOT_ALLOWED on a donor-only route (FR-005)", async () => {
  const h = await harness();
  try {
    h.org.setMembership(USER, ORG_A, member("NGO_ADMIN" as DonorRole));
    const r = await h.call(await h.bearer());
    assert.equal(r.status, 422);
    assert.match(r.text, /ORGANIZATION_TYPE_NOT_ALLOWED/);
    assert.doesNotMatch(r.text, /secret/);
  } finally {
    await h.close();
  }
});

test("Organization_Service failure gives 503 UPSTREAM_UNAVAILABLE over HTTP", async () => {
  const h = await harness();
  try {
    h.org.setMembership(USER, ORG_A, member("DONOR_ADMIN"));
    h.org.setUnavailable(true);
    const r = await h.call(await h.bearer());
    assert.equal(r.status, 503);
    assert.match(r.text, /UPSTREAM_UNAVAILABLE/);
    assert.doesNotMatch(r.text, /secret/);
    assert.equal(h.denied.length, 0);
  } finally {
    await h.close();
  }
});
