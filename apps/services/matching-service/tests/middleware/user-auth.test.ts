import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AppError,
  TestAuthProvider,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import type { NgoProjectionReader } from "../../src/modules/matching/application/ports/ngo-projection-reader.ts";
import type { PlatformAccountReader } from "../../src/modules/matching/application/ports/platform-account-reader.ts";
import {
  requireVerifiedNgo,
  verifiedNgoContextOf,
} from "../../src/modules/matching/presentation/middleware/require-verified-ngo.middleware.ts";
import { requirePlatformAdmin } from "../../src/modules/matching/presentation/middleware/require-platform-admin.middleware.ts";
import { bearer, buildApp, call } from "./harness.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const OUTSIDER = "22222222-2222-4222-8222-222222222222";
const ORG = "org-verified";
const ORG_PENDING = "org-pending";
const ORG_OTHER = "org-of-someone-else";

/** In-memory port: membership is keyed by user and organization, the status by organization. */
function ngoReader(
  calls: { userId: string; organizationId: string }[] = [],
): NgoProjectionReader {
  const status = {
    [ORG]: "VERIFIED",
    [ORG_PENDING]: "PENDING",
    "org-suspended": "SUSPENDED",
    "org-rejected": "REJECTED",
    [ORG_OTHER]: "VERIFIED",
  } as const;
  const members = new Set([
    `${USER}|${ORG}`,
    `${USER}|${ORG_PENDING}`,
    `${USER}|org-suspended`,
    `${USER}|org-rejected`,
    `${OUTSIDER}|${ORG_OTHER}`,
  ]);
  return {
    findActiveMembership: (userId, organizationId) => {
      calls.push({ userId, organizationId });
      const verificationStatus = (
        status as Record<
          string,
          "VERIFIED" | "PENDING" | "SUSPENDED" | "REJECTED"
        >
      )[organizationId];
      return Promise.resolve(
        members.has(`${userId}|${organizationId}`) &&
          verificationStatus !== undefined
          ? { organizationId, verificationStatus }
          : undefined,
      );
    },
  };
}

async function marketplaceApp(
  reader: NgoProjectionReader,
  auth?: TestAuthProvider,
) {
  const provider = auth ?? (await TestAuthProvider.create());
  const app = buildApp((a) => {
    a.get(
      "/api/v1/marketplace",
      userTokenMiddleware(provider),
      requireVerifiedNgo(reader),
      (_req, res) => {
        res.json({ ok: true, org: verifiedNgoContextOf(res)?.organizationId });
      },
    );
  });
  return { app, provider };
}

const MARKET = "/api/v1/marketplace";
const org = (id: string) => ({ "x-active-organization-id": id });

test("user token: missing, malformed and wrong-role tokens give 401 UNAUTHENTICATED", async () => {
  const { app, provider } = await marketplaceApp(ngoReader());
  const cases: Record<string, string>[] = [
    {},
    bearer("not-a-jwt"),
    bearer(await provider.issueToken({ role: "anon", sub: USER })),
    bearer(await provider.issueToken({ role: "service_role", sub: USER })),
    bearer(await provider.issueToken({ role: null, sub: USER })),
    bearer(await provider.issueToken({ sub: null })),
    bearer(await provider.issueToken({ sub: USER, audience: "other" })),
  ];
  for (const headers of cases) {
    const r = await call(app, MARKET, { ...headers, ...org(ORG) });
    assert.equal(r.status, 401);
    assert.equal(r.code, "UNAUTHENTICATED");
    assert.doesNotMatch(r.text, /"ok"/);
  }
});

test("user token: expired token gives 401 TOKEN_EXPIRED", async () => {
  const { app, provider } = await marketplaceApp(ngoReader());
  const past = Math.floor(Date.now() / 1000) - 3600;
  const token = await provider.issueToken({
    sub: USER,
    issuedAt: past - 60,
    expiresAt: past,
  });
  const r = await call(app, MARKET, { ...bearer(token), ...org(ORG) });
  assert.equal(r.status, 401);
  assert.equal(r.code, "TOKEN_EXPIRED");
});

test("member of a VERIFIED NGO passes and the context carries the verified organization", async () => {
  const { app, provider } = await marketplaceApp(ngoReader());
  const token = await provider.issueToken({ sub: USER });
  const r = await call(app, MARKET, { ...bearer(token), ...org(ORG) });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.text), { ok: true, org: ORG });
});

test("non-VERIFIED NGO caller gets 403 NGO_NOT_VERIFIED", async () => {
  const { app, provider } = await marketplaceApp(ngoReader());
  const token = await provider.issueToken({ sub: USER });
  for (const id of [ORG_PENDING, "org-suspended", "org-rejected"]) {
    const r = await call(app, MARKET, { ...bearer(token), ...org(id) });
    assert.equal(r.status, 403, id);
    assert.equal(r.code, "NGO_NOT_VERIFIED");
    assert.doesNotMatch(r.text, /"ok"/);
  }
});

test("a client-supplied organization id the caller does not belong to is refused with NGO_NOT_VERIFIED", async () => {
  const { app, provider } = await marketplaceApp(ngoReader());
  const token = await provider.issueToken({ sub: USER });
  // ORG_OTHER is VERIFIED, but USER is not a member of it (IDOR attempt).
  const r = await call(app, MARKET, { ...bearer(token), ...org(ORG_OTHER) });
  assert.equal(r.status, 403);
  assert.equal(r.code, "NGO_NOT_VERIFIED");
  // Unknown organization (no projection row) is indistinguishable.
  const unknown = await call(app, MARKET, {
    ...bearer(token),
    ...org("does-not-exist"),
  });
  assert.equal(unknown.code, "NGO_NOT_VERIFIED");
});

test("the port receives the user id from the verified token, not from a header", async () => {
  const calls: { userId: string; organizationId: string }[] = [];
  const { app, provider } = await marketplaceApp(ngoReader(calls));
  const token = await provider.issueToken({ sub: USER });
  await call(app, MARKET, {
    ...bearer(token),
    ...org(ORG),
    "x-user-id": OUTSIDER,
  });
  assert.deepEqual(calls, [{ userId: USER, organizationId: ORG }]);
});

test("missing or oversized active-organization header gives 403 FORBIDDEN without calling the port", async () => {
  const calls: { userId: string; organizationId: string }[] = [];
  const { app, provider } = await marketplaceApp(ngoReader(calls));
  const token = await provider.issueToken({ sub: USER });
  const none = await call(app, MARKET, bearer(token));
  assert.equal(none.status, 403);
  assert.equal(none.code, "FORBIDDEN");
  const long = await call(app, MARKET, {
    ...bearer(token),
    ...org("x".repeat(129)),
  });
  assert.equal(long.code, "FORBIDDEN");
  assert.equal(calls.length, 0);
});

test("a failing projection port fails closed with 503 UPSTREAM_UNAVAILABLE", async () => {
  const { app, provider } = await marketplaceApp({
    findActiveMembership: () => Promise.reject(new Error("db down")),
  });
  const token = await provider.issueToken({ sub: USER });
  const r = await call(app, MARKET, { ...bearer(token), ...org(ORG) });
  assert.equal(r.status, 503);
  assert.equal(r.code, "UPSTREAM_UNAVAILABLE");
  assert.doesNotMatch(r.text, /db down/);
});

test("the gate does not trust a port result for a different organization", async () => {
  const { app, provider } = await marketplaceApp({
    findActiveMembership: () =>
      Promise.resolve({
        organizationId: ORG_OTHER,
        verificationStatus: "VERIFIED" as const,
      }),
  });
  const token = await provider.issueToken({ sub: USER });
  const r = await call(app, MARKET, { ...bearer(token), ...org(ORG) });
  assert.equal(r.code, "NGO_NOT_VERIFIED");
});

function adminReader(
  context: Awaited<ReturnType<PlatformAccountReader["getAccountContext"]>>,
): PlatformAccountReader {
  return { getAccountContext: () => Promise.resolve(context) };
}

async function adminApp(reader: PlatformAccountReader) {
  const provider = await TestAuthProvider.create();
  const app = buildApp((a) => {
    a.get(
      "/api/v1/match-policies",
      userTokenMiddleware(provider),
      requirePlatformAdmin(reader),
      (_req, res) => {
        res.json({ ok: true });
      },
    );
  });
  return { app, provider };
}

const POLICIES = "/api/v1/match-policies";

test("platform admin: PLATFORM_ADMIN passes", async () => {
  const { app, provider } = await adminApp(
    adminReader({ accountStatus: "ACTIVE", platformRoles: ["PLATFORM_ADMIN"] }),
  );
  const token = await provider.issueToken({ sub: USER });
  assert.equal((await call(app, POLICIES, bearer(token))).status, 200);
});

test("platform admin: non-admin and disabled admin give 403 FORBIDDEN", async () => {
  for (const context of [
    { accountStatus: "ACTIVE", platformRoles: [] },
    { accountStatus: "DISABLED", platformRoles: ["PLATFORM_ADMIN"] },
  ] as const) {
    const { app, provider } = await adminApp(adminReader(context));
    const token = await provider.issueToken({ sub: USER });
    const r = await call(app, POLICIES, bearer(token));
    assert.equal(r.status, 403);
    assert.equal(r.code, "FORBIDDEN");
  }
});

test("platform admin: missing token gives 401, source failure gives 503", async () => {
  const { app, provider } = await adminApp({
    getAccountContext: () => Promise.reject(new Error("organization down")),
  });
  assert.equal((await call(app, POLICIES)).status, 401);
  const token = await provider.issueToken({ sub: USER });
  const r = await call(app, POLICIES, bearer(token));
  assert.equal(r.status, 503);
  assert.equal(r.code, "UPSTREAM_UNAVAILABLE");
  assert.doesNotMatch(r.text, /organization down/);
});

test("platform admin: an AppError from the source is passed through unchanged", async () => {
  const { app, provider } = await adminApp({
    getAccountContext: () =>
      Promise.reject(new AppError(503, "UPSTREAM_UNAVAILABLE", "x")),
  });
  const token = await provider.issueToken({ sub: USER });
  const r = await call(app, POLICIES, bearer(token));
  assert.equal(r.code, "UPSTREAM_UNAVAILABLE");
});
