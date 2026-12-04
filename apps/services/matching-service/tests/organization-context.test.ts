// PL-006: real implementations of the two ports (NgoProjectionReader, PlatformAccountReader) over
// Organization_Service's membership snapshot. No database: the projection lookup and the HTTP layer are fakes.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, test } from "node:test";
import { JwtServiceIdentityVerifier } from "@pantryloop/backend-common";
import { loadConfig } from "@pantryloop/backend-common";
import type { NgoVerificationStatus } from "../src/modules/matching/application/ports/ngo-projection-reader.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import {
  HttpOrganizationContextClient,
  ORGANIZATION_READ_MEMBERSHIP_SCOPE,
} from "../src/modules/matching/infrastructure/organization-context/http-organization-context-client.ts";
import {
  OrganizationNgoProjectionReader,
  OrganizationPlatformAccountReader,
  buildOrganizationContextClient,
} from "../src/modules/matching/infrastructure/organization-context/organization-context-readers.ts";
import {
  ORGANIZATION_SERVICE_AUDIENCE,
  createServiceTokenProvider,
} from "../src/modules/matching/infrastructure/organization-context/service-token-provider.ts";
import { StubOrganizationContextClient } from "../src/modules/matching/infrastructure/organization-context/stub-organization-context-client.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";

const keyPair = (): { privateKey: string; publicKey: string } =>
  generateKeyPairSync("ec", {
    namedCurve: "P-256",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });

const snapshotBody = {
  accountStatus: "ACTIVE",
  platformRoles: [],
  memberships: [
    {
      organizationId: ORG,
      organizationType: "NGO",
      role: "NGO_ADMIN",
      organizationStatus: "VERIFIED",
    },
  ],
  // Fields outside the contract are ignored, never forwarded.
  legalName: "ignored",
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("HttpOrganizationContextClient", () => {
  test("calls the membership snapshot URL with a bearer token and the correlation id", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const client = new HttpOrganizationContextClient({
      baseUrl: "http://organization.internal:3002/",
      getServiceToken: () => Promise.resolve("service-token-value"),
      getCorrelationId: () => "corr-1",
      fetchImpl: (input, init) => {
        calls.push({
          url: String(input),
          headers: init?.headers as Record<string, string>,
        });
        return Promise.resolve(jsonResponse(snapshotBody));
      },
    });
    const snapshot = await client.getMembershipSnapshot("user/with space");
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0]?.url,
      "http://organization.internal:3002/internal/v1/users/user%2Fwith%20space/membership-snapshot",
    );
    assert.equal(
      calls[0]?.headers["authorization"],
      "Bearer service-token-value",
    );
    assert.equal(calls[0]?.headers["x-correlation-id"], "corr-1");
    assert.equal(snapshot.accountStatus, "ACTIVE");
    assert.equal(snapshot.memberships.length, 1);
    assert.ok(!("legalName" in snapshot));
  });

  test("every failure rejects with UPSTREAM_UNAVAILABLE and leaks no cause", async () => {
    const failures: Record<string, () => Promise<Response>> = {
      network: () =>
        Promise.reject(new Error("connect ECONNREFUSED 10.0.0.9:3002")),
      "500": () => Promise.resolve(jsonResponse({}, 500)),
      "404": () => Promise.resolve(jsonResponse({}, 404)),
      "401": () => Promise.resolve(jsonResponse({}, 401)),
      "malformed body": () => Promise.resolve(new Response("not json")),
      "wrong shape": () =>
        Promise.resolve(
          jsonResponse({
            accountStatus: "WEIRD",
            platformRoles: [],
            memberships: [],
          }),
        ),
      "missing memberships": () =>
        Promise.resolve(
          jsonResponse({ accountStatus: "ACTIVE", platformRoles: [] }),
        ),
    };
    for (const [name, respond] of Object.entries(failures)) {
      const client = new HttpOrganizationContextClient({
        baseUrl: "http://organization.internal:3002",
        getServiceToken: () => Promise.resolve("t"),
        fetchImpl: respond,
      });
      await assert.rejects(
        client.getMembershipSnapshot(USER),
        (error: unknown) => {
          const app = error as {
            status?: number;
            code?: string;
            message?: string;
          };
          assert.equal(app.status, 503, name);
          assert.equal(app.code, "UPSTREAM_UNAVAILABLE", name);
          assert.ok(!String(app.message).includes("10.0.0.9"), name);
          return true;
        },
        name,
      );
    }
    const tokenFailure = new HttpOrganizationContextClient({
      baseUrl: "http://organization.internal:3002",
      getServiceToken: () => Promise.reject(new Error("signer broke")),
      fetchImpl: () => Promise.resolve(jsonResponse(snapshotBody)),
    });
    await assert.rejects(tokenFailure.getMembershipSnapshot(USER), {
      code: "UPSTREAM_UNAVAILABLE",
    });
  });

  test("a slow upstream times out as UPSTREAM_UNAVAILABLE", async () => {
    const client = new HttpOrganizationContextClient({
      baseUrl: "http://organization.internal:3002",
      getServiceToken: () => Promise.resolve("t"),
      timeoutMs: 20,
      fetchImpl: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    });
    await assert.rejects(client.getMembershipSnapshot(USER), {
      code: "UPSTREAM_UNAVAILABLE",
    });
  });
});

describe("OrganizationNgoProjectionReader (FR-018, SEC-002)", () => {
  async function find(options: {
    projected: NgoVerificationStatus | undefined;
    configure?: (stub: StubOrganizationContextClient) => void;
    organizationId?: string;
  }) {
    const stub = new StubOrganizationContextClient();
    const lookups: string[] = [];
    options.configure?.(stub);
    const reader = new OrganizationNgoProjectionReader(stub, (id) => {
      lookups.push(id);
      return Promise.resolve(options.projected);
    });
    const view = await reader.findActiveMembership(
      USER,
      options.organizationId ?? ORG,
    );
    return { view, lookups };
  }

  test("an active NGO member of a VERIFIED NGO is VERIFIED only when the projection and the live status agree", async () => {
    const { view } = await find({
      projected: "VERIFIED",
      configure: (stub) => stub.setMembership(USER, ORG),
    });
    assert.deepEqual(view, {
      organizationId: ORG,
      verificationStatus: "VERIFIED",
    });
  });

  test("the stricter of the two statuses wins", async () => {
    const liveSuspended = await find({
      projected: "VERIFIED",
      configure: (stub) =>
        stub.setMembership(USER, ORG, { organizationStatus: "SUSPENDED" }),
    });
    assert.equal(liveSuspended.view?.verificationStatus, "SUSPENDED");
    const projectionPending = await find({
      projected: "PENDING",
      configure: (stub) => stub.setMembership(USER, ORG),
    });
    assert.equal(projectionPending.view?.verificationStatus, "PENDING");
  });

  test("no membership, a non-NGO membership, a disabled account or no projection row resolve to undefined", async () => {
    assert.equal((await find({ projected: "VERIFIED" })).view, undefined);
    assert.equal(
      (
        await find({
          projected: "VERIFIED",
          configure: (stub) =>
            stub.setMembership(USER, ORG, {
              organizationType: "DONOR",
              role: "DONOR_ADMIN",
            }),
        })
      ).view,
      undefined,
    );
    assert.equal(
      (
        await find({
          projected: "VERIFIED",
          configure: (stub) => {
            stub.setMembership(USER, ORG);
            stub.setAccountStatus(USER, "DISABLED");
          },
        })
      ).view,
      undefined,
    );
    assert.equal(
      (
        await find({
          projected: undefined,
          configure: (stub) => stub.setMembership(USER, ORG),
        })
      ).view,
      undefined,
    );
  });

  test("it does not touch the projection for a caller with no membership, and it never trusts the pair", async () => {
    const none = await find({ projected: "VERIFIED" });
    assert.deepEqual(
      none.lookups,
      [],
      "no projection read without a live membership",
    );
    // The membership of another organization does not grant this one.
    const other = await find({
      projected: "VERIFIED",
      configure: (stub) =>
        stub.setMembership(USER, "33333333-3333-4333-8333-333333333333"),
    });
    assert.equal(other.view, undefined);
  });

  test("organization ids compare without regard to letter case", async () => {
    const { view } = await find({
      projected: "VERIFIED",
      configure: (stub) => stub.setMembership(USER, ORG),
      organizationId: ORG.toUpperCase(),
    });
    assert.equal(view?.verificationStatus, "VERIFIED");
  });

  test("an unavailable Organization_Service rejects with UPSTREAM_UNAVAILABLE", async () => {
    const stub = new StubOrganizationContextClient();
    stub.setUnavailable(true);
    const reader = new OrganizationNgoProjectionReader(stub, () =>
      Promise.resolve("VERIFIED"),
    );
    await assert.rejects(reader.findActiveMembership(USER, ORG), {
      code: "UPSTREAM_UNAVAILABLE",
    });
  });
});

describe("OrganizationPlatformAccountReader", () => {
  test("maps the snapshot's account status and platform roles", async () => {
    const stub = new StubOrganizationContextClient();
    stub.setPlatformAdmin(USER);
    const reader = new OrganizationPlatformAccountReader(stub);
    assert.deepEqual(await reader.getAccountContext(USER), {
      accountStatus: "ACTIVE",
      platformRoles: ["PLATFORM_ADMIN"],
    });
    stub.setAccountStatus(USER, "DISABLED");
    assert.equal(
      (await reader.getAccountContext(USER)).accountStatus,
      "DISABLED",
    );
    assert.deepEqual(await reader.getAccountContext("someone-else"), {
      accountStatus: "ACTIVE",
      platformRoles: [],
    });
  });
});

describe("configuration and service token", () => {
  const baseEnv = {
    SERVICE_NAME: "matching-service",
    PORT: "3003",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  };

  test("unset Organization settings fail closed with 503 on every call", async () => {
    const config = loadConfig(serviceConfigSchema, baseEnv);
    assert.equal(config.ORGANIZATION_SERVICE_URL, undefined);
    const client = buildOrganizationContextClient(config);
    await assert.rejects(client.getMembershipSnapshot(USER), {
      code: "UPSTREAM_UNAVAILABLE",
    });
    // A URL without a signing key is still unconfigured.
    const urlOnly = buildOrganizationContextClient(
      loadConfig(serviceConfigSchema, {
        ...baseEnv,
        ORGANIZATION_SERVICE_URL: "http://organization.internal:3002",
      }),
    );
    await assert.rejects(urlOnly.getMembershipSnapshot(USER), {
      code: "UPSTREAM_UNAVAILABLE",
    });
  });

  test("the new settings validate, and an invalid value stops startup", () => {
    const config = loadConfig(serviceConfigSchema, {
      ...baseEnv,
      ORGANIZATION_SERVICE_URL: "http://organization.internal:3002",
      INTERNAL_TOKEN_TTL_SECONDS: "30",
    });
    assert.equal(config.INTERNAL_TOKEN_TTL_SECONDS, 30);
    assert.throws(() =>
      loadConfig(serviceConfigSchema, {
        ...baseEnv,
        INTERNAL_TOKEN_TTL_SECONDS: "0",
      }),
    );
    assert.throws(() =>
      loadConfig(serviceConfigSchema, {
        ...baseEnv,
        ORGANIZATION_SERVICE_URL: "not a url",
      }),
    );
    const empty = loadConfig(serviceConfigSchema, {
      ...baseEnv,
      ORGANIZATION_SERVICE_URL: "",
      SERVICE_IDENTITY_PRIVATE_KEY: "",
      INTERNAL_TOKEN_TTL_SECONDS: "",
    });
    assert.equal(empty.ORGANIZATION_SERVICE_URL, undefined);
    assert.equal(empty.SERVICE_IDENTITY_PRIVATE_KEY, undefined);
    assert.equal(empty.INTERNAL_TOKEN_TTL_SECONDS, undefined);
  });

  test("the service token is short lived, scoped, signed as matching-service and cached until near expiry", async () => {
    const pair = keyPair();
    let now = 1_000_000_000_000;
    const getToken = createServiceTokenProvider({
      privateKeyPem: pair.privateKey,
      audience: ORGANIZATION_SERVICE_AUDIENCE,
      scopes: [ORGANIZATION_READ_MEMBERSHIP_SCOPE],
      ttlSeconds: 30,
      refreshMarginSeconds: 5,
      now: () => now,
      keyId: "matching-test",
    });
    const first = await getToken();
    assert.equal(await getToken(), first, "cached");
    const verifier = new JwtServiceIdentityVerifier({
      publicKeys: {
        "matching-service": [
          { kid: "matching-test", publicKey: pair.publicKey },
        ],
      },
      now: () => now,
    });
    const identity = await verifier.verify(first, {
      audience: ORGANIZATION_SERVICE_AUDIENCE,
      scopes: [ORGANIZATION_READ_MEMBERSHIP_SCOPE],
    });
    assert.equal(identity.caller, "matching-service");
    assert.deepEqual(
      [...identity.scopes],
      [ORGANIZATION_READ_MEMBERSHIP_SCOPE],
    );
    now += 26_000;
    const refreshed = await getToken();
    assert.notEqual(refreshed, first, "re-signed shortly before expiry");
    // A token for another audience is refused.
    await assert.rejects(
      verifier.verify(refreshed, { audience: "matching-service", scopes: [] }),
    );
  });

  test("the configured client signs a token the Organization service can verify", async () => {
    const pair = keyPair();
    const verifier = new JwtServiceIdentityVerifier({
      publicKeys: { "matching-service": pair.publicKey },
    });
    const seen: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
      seen.push(
        String((init?.headers as Record<string, string>)["authorization"]),
      );
      return Promise.resolve(jsonResponse(snapshotBody));
    }) as typeof fetch;
    try {
      const client = buildOrganizationContextClient(
        loadConfig(serviceConfigSchema, {
          ...baseEnv,
          ORGANIZATION_SERVICE_URL: "http://organization.internal:3002",
          SERVICE_IDENTITY_PRIVATE_KEY: pair.privateKey,
        }),
      );
      const snapshot = await client.getMembershipSnapshot(USER);
      assert.equal(snapshot.accountStatus, "ACTIVE");
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(seen.length, 1);
    const token = (seen[0] as string).replace(/^Bearer /, "");
    const identity = await verifier.verify(token, {
      audience: ORGANIZATION_SERVICE_AUDIENCE,
      scopes: [ORGANIZATION_READ_MEMBERSHIP_SCOPE],
    });
    assert.equal(identity.caller, "matching-service");
  });
});
