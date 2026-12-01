import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { HttpOrganizationContextClient } from "../src/modules/donation/infrastructure/organization-context/http-organization-context-client.ts";
import { StubOrganizationContextClient } from "../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";

const isUpstream = (e: unknown): boolean =>
  e instanceof AppError &&
  e.code === "UPSTREAM_UNAVAILABLE" &&
  e.status === 503;

test("stub returns fixture membership and reflects removal immediately", async () => {
  const stub = new StubOrganizationContextClient();
  stub.setMembership("u1", "o1", {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  assert.deepEqual(await stub.checkMembership("u1", "o1"), {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  stub.removeMembership("u1", "o1");
  assert.deepEqual(await stub.checkMembership("u1", "o1"), { active: false });
  assert.deepEqual(await stub.checkMembership("u1", "o2"), { active: false });
});

test("stub rejects with UPSTREAM_UNAVAILABLE when unavailable", async () => {
  const stub = new StubOrganizationContextClient();
  stub.setUnavailable(true);
  await assert.rejects(stub.checkMembership("u1", "o1"), isUpstream);
});

function httpClient(fetchImpl: typeof fetch): HttpOrganizationContextClient {
  return new HttpOrganizationContextClient({
    baseUrl: "http://org.internal:3001/",
    getServiceToken: () => Promise.resolve("svc-token"),
    getCorrelationId: () => "corr-1",
    fetchImpl,
  });
}

test("http client calls the internal URL with a bearer service token", async () => {
  let seenUrl = "";
  let seenHeaders: Record<string, string> = {};
  const client = httpClient(((url: string, init: RequestInit) => {
    seenUrl = url;
    seenHeaders = init.headers as Record<string, string>;
    return Promise.resolve(
      Response.json({
        active: true,
        role: "DONOR_STAFF",
        organizationStatus: "SUSPENDED",
      }),
    );
  }) as unknown as typeof fetch);
  const result = await client.checkMembership("user 1", "org-1");
  assert.deepEqual(result, {
    active: true,
    role: "DONOR_STAFF",
    organizationStatus: "SUSPENDED",
  });
  assert.equal(
    seenUrl,
    "http://org.internal:3001/internal/v1/organizations/org-1/memberships/user%201",
  );
  assert.equal(seenHeaders["authorization"], "Bearer svc-token");
  assert.equal(seenHeaders["x-correlation-id"], "corr-1");
});

test("http client maps 404 to no membership", async () => {
  const client = httpClient((() =>
    Promise.resolve(
      new Response(null, { status: 404 }),
    )) as unknown as typeof fetch);
  assert.deepEqual(await client.checkMembership("u", "o"), { active: false });
});

test("http client maps network error, 5xx, 401, malformed body and token failure to UPSTREAM_UNAVAILABLE", async () => {
  const cases: (typeof fetch)[] = [
    (() =>
      Promise.reject(new Error("ECONNREFUSED"))) as unknown as typeof fetch,
    (() =>
      Promise.resolve(
        new Response("x", { status: 500 }),
      )) as unknown as typeof fetch,
    (() =>
      Promise.resolve(
        new Response("x", { status: 401 }),
      )) as unknown as typeof fetch,
    (() =>
      Promise.resolve(
        Response.json({ active: true, role: "NGO_ADMIN" }),
      )) as unknown as typeof fetch,
    (() =>
      Promise.resolve(
        new Response("not json", { status: 200 }),
      )) as unknown as typeof fetch,
  ];
  for (const f of cases) {
    await assert.rejects(httpClient(f).checkMembership("u", "o"), isUpstream);
  }
  const tokenFail = new HttpOrganizationContextClient({
    baseUrl: "http://x",
    getServiceToken: () => Promise.reject(new Error("no token")),
    fetchImpl: (() =>
      Promise.resolve(
        Response.json({ active: false }),
      )) as unknown as typeof fetch,
  });
  await assert.rejects(tokenFail.checkMembership("u", "o"), isUpstream);
});

test("http client does not cache: each call hits upstream", async () => {
  let calls = 0;
  const client = httpClient((() => {
    calls += 1;
    return Promise.resolve(Response.json({ active: false }));
  }) as unknown as typeof fetch);
  await client.checkMembership("u", "o");
  await client.checkMembership("u", "o");
  assert.equal(calls, 2);
});
