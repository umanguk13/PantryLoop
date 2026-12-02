import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import {
  buildImageStorage,
  buildOrganizationIntegration,
  createDonationApi,
  createUnitOfWork,
  type OrganizationIntegration,
} from "../src/composition.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";
import { HttpSupabaseStorage } from "../src/modules/donation/infrastructure/storage/http-supabase-storage.ts";
import { StorageUnavailableError } from "../src/modules/donation/infrastructure/storage/image-storage.ts";
import { FakeImageReEncoder } from "../src/modules/donation/infrastructure/storage/image-re-encoder.ts";
import { StubOrganizationContextClient } from "../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import { createServiceTokenProvider } from "../src/modules/donation/infrastructure/organization-context/service-token-provider.ts";
import { INTERNAL_SCOPES } from "../src/modules/donation/presentation/middleware/internal-auth.middleware.ts";
import type { DonationUnitOfWork } from "../src/modules/donation/infrastructure/prisma/repositories.ts";

const DONATION_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const ORG_ID = "33333333-3333-4333-8333-333333333333";

const pem = generateKeyPairSync("ec", {
  namedCurve: "P-256",
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const BASE_ENV = {
  SERVICE_NAME: "donation-service",
  PORT: "3002",
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  SERVICE_IDENTITY_PUBLIC_KEYS: JSON.stringify({
    "reservation-service": pem.publicKey,
  }),
  DONATION_CATEGORY_CATALOG: "COOKED",
};

interface Recorded {
  audits: { action: string; resource: string; outcome: string }[];
  internalReads: string[];
}

/** A unit of work that records what the routers asked of it. No database. */
function fakeUnitOfWork(recorded: Recorded): DonationUnitOfWork {
  const ctx = {
    repositories: {
      donations: {
        findByIdForInternal: (id: string) => {
          recorded.internalReads.push(id);
          return Promise.resolve(null);
        },
      },
      holds: { listActiveForInternal: () => Promise.resolve([]) },
    },
    audit: {
      record: (entry: {
        action: string;
        resource: string;
        outcome: string;
      }) => {
        recorded.audits.push(entry);
        return Promise.resolve();
      },
    },
    outbox: { add: () => Promise.resolve() },
    onCommit: () => undefined,
  };
  return {
    run: (work: (c: typeof ctx) => Promise<unknown>) => work(ctx),
  } as unknown as DonationUnitOfWork;
}

async function withApp<T>(
  run: (ctx: {
    url: string;
    auth: TestAuthProvider;
    orgs: StubOrganizationContextClient;
    recorded: Recorded;
  }) => Promise<T>,
  options: { mount?: boolean } = {},
): Promise<T> {
  const config = loadConfig(serviceConfigSchema, BASE_ENV);
  const { logger, metrics } = createObservability(config);
  const auth = await TestAuthProvider.create();
  const orgs = new StubOrganizationContextClient();
  orgs.setMembership(USER_ID, ORG_ID, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  const organization: OrganizationIntegration = {
    organizationContext: orgs,
    accounts: {
      getAccountContext: () =>
        Promise.resolve({ accountStatus: "ACTIVE", platformRoles: [] }),
    },
  };
  const recorded: Recorded = { audits: [], internalReads: [] };
  const api = createDonationApi({
    config,
    uow: fakeUnitOfWork(recorded),
    authProvider: auth,
    organization,
    storage: {
      putObject: () => Promise.resolve(),
      deleteObject: () => Promise.resolve(),
      getSignedUrl: () => Promise.resolve("https://signed.invalid/x"),
    },
    reEncoder: new FakeImageReEncoder(),
  });
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    ...(options.mount === false ? {} : api),
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    return await run({
      url: `http://127.0.0.1:${port}`,
      auth,
      orgs,
      recorded,
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function serviceToken(): Promise<string> {
  return createServiceTokenProvider({
    privateKeyPem: pem.privateKey,
    caller: "reservation-service",
    audience: "donation-service",
    scopes: [INTERNAL_SCOPES.readReservability],
  })();
}

test("public router is mounted behind the user token", async () => {
  await withApp(async ({ url }) => {
    const res = await fetch(`${url}/api/v1/donations/reference-data`);
    assert.equal(res.status, 401);
  });
});

test("reference-data uses the user chain: account status, no tenant header needed", async () => {
  await withApp(async ({ url, auth }) => {
    const token = await auth.issueToken({ sub: USER_ID });
    const res = await fetch(`${url}/api/v1/donations/reference-data`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });
});

test("tenant routes require the active organization header and a live membership", async () => {
  await withApp(async ({ url, auth, recorded }) => {
    const token = await auth.issueToken({ sub: USER_ID });
    const noHeader = await fetch(`${url}/api/v1/donations`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(noHeader.status, 403);

    const stranger = "44444444-4444-4444-8444-444444444444";
    const denied = await fetch(`${url}/api/v1/donations`, {
      headers: {
        authorization: `Bearer ${token}`,
        "x-active-organization-id": stranger,
      },
    });
    assert.equal(denied.status, 404);
    // The tenant resolver records an ACCESS_DENIED / DENIED audit event through the unit of work.
    assert.equal(recorded.audits.length, 1);
    assert.equal(recorded.audits[0]?.action, "ACCESS_DENIED");
    assert.equal(recorded.audits[0]?.outcome, "DENIED");
    assert.ok(!JSON.stringify(recorded.audits).includes(stranger));
  });
});

test("internal router accepts a scoped service token and refuses user tokens", async () => {
  await withApp(async ({ url, auth, recorded }) => {
    const path = `${url}/internal/v1/donations/${DONATION_ID}/reservability`;
    assert.equal((await fetch(path)).status, 401);

    const user = await auth.issueToken({ sub: USER_ID });
    assert.equal(
      (await fetch(path, { headers: { authorization: `Bearer ${user}` } }))
        .status,
      403,
    );
    assert.deepEqual(recorded.internalReads, []);

    const res = await fetch(path, {
      headers: { authorization: `Bearer ${await serviceToken()}` },
    });
    // The fake unit of work reports no such donation. Reaching it proves the route is mounted and authorized.
    assert.equal(res.status, 404);
    assert.deepEqual(recorded.internalReads, [DONATION_ID]);
  });
});

test("the private-location internal route is not mounted (ADR-0002)", async () => {
  await withApp(async ({ url, recorded }) => {
    const res = await fetch(
      `${url}/internal/v1/donations/${DONATION_ID}/private-location`,
      { headers: { authorization: `Bearer ${await serviceToken()}` } },
    );
    assert.equal(res.status, 404);
    assert.deepEqual(recorded.internalReads, []);
  });
});

test("without router dependencies the skeleton stays unchanged", async () => {
  await withApp(
    async ({ url }) => {
      assert.equal((await fetch(`${url}/health`)).status, 200);
      assert.equal(
        (await fetch(`${url}/api/v1/donations/reference-data`)).status,
        404,
      );
      assert.equal(
        (await fetch(`${url}/internal/v1/donations/${DONATION_ID}/snapshot`))
          .status,
        404,
      );
    },
    { mount: false },
  );
});

test("unset service-token keys refuse every internal call", async () => {
  const config = loadConfig(serviceConfigSchema, {
    ...BASE_ENV,
    SERVICE_IDENTITY_PUBLIC_KEYS: "",
  });
  const recorded: Recorded = { audits: [], internalReads: [] };
  const { internalApi } = createDonationApi({
    config,
    uow: fakeUnitOfWork(recorded),
    storage: buildImageStorage({}),
    reEncoder: new FakeImageReEncoder(),
  });
  const { logger, metrics } = createObservability(config);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    internalApi,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(
      `http://127.0.0.1:${port}/internal/v1/donations/${DONATION_ID}/reservability`,
      { headers: { authorization: `Bearer ${await serviceToken()}` } },
    );
    assert.equal(res.status, 401);
    assert.deepEqual(recorded.internalReads, []);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("unset user-token settings fail closed with 503", async () => {
  const config = loadConfig(serviceConfigSchema, BASE_ENV);
  const { publicApi } = createDonationApi({
    config,
    uow: fakeUnitOfWork({ audits: [], internalReads: [] }),
    storage: buildImageStorage({}),
    reEncoder: new FakeImageReEncoder(),
  });
  const { logger, metrics } = createObservability(config);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    publicApi,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(
      `http://127.0.0.1:${port}/api/v1/donations/reference-data`,
      { headers: { authorization: "Bearer a.b.c" } },
    );
    assert.equal(res.status, 503);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("storage is the real adapter when configured and fails closed otherwise", async () => {
  assert.ok(
    buildImageStorage({
      SUPABASE_URL: "https://project.invalid",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-test-value",
      STORAGE_BUCKET_DONATION_IMAGES: "donation-images",
    }) instanceof HttpSupabaseStorage,
  );
  const unset = buildImageStorage({});
  await assert.rejects(unset.getSignedUrl("a/b", 60), StorageUnavailableError);
  await assert.rejects(
    unset.putObject("a/b", Buffer.from("x"), "image/png"),
    StorageUnavailableError,
  );
  await assert.rejects(unset.deleteObject("a/b"), StorageUnavailableError);
});

test("unconfigured Organization Service fails closed with UPSTREAM_UNAVAILABLE", async () => {
  const config = loadConfig(serviceConfigSchema, BASE_ENV);
  const organization = buildOrganizationIntegration(config);
  const expected = { code: "UPSTREAM_UNAVAILABLE" };
  await assert.rejects(
    organization.organizationContext.checkMembership(USER_ID, ORG_ID),
    expected,
  );
  await assert.rejects(
    organization.accounts.getAccountContext(USER_ID),
    expected,
  );
});

test("the runtime refuses to start without a database URL or with another role", () => {
  const config = loadConfig(serviceConfigSchema, BASE_ENV);
  assert.throws(() => createUnitOfWork(config), /DONATION_DATABASE_URL/);
  const migration = loadConfig(serviceConfigSchema, {
    ...BASE_ENV,
    DONATION_DATABASE_URL:
      "postgresql://donation_mig:secret-value@localhost:5432/pantryloop?schema=donation",
  });
  assert.throws(
    () => createUnitOfWork(migration),
    (error: unknown) =>
      error instanceof Error && !error.message.includes("secret-value"),
  );
});

test("JWT algorithm allowlist rejects HMAC and none", () => {
  for (const value of ["HS256", "none"]) {
    assert.throws(() =>
      loadConfig(serviceConfigSchema, {
        ...BASE_ENV,
        JWT_ALGORITHMS_ALLOWED: value,
      }),
    );
  }
  const config = loadConfig(serviceConfigSchema, {
    ...BASE_ENV,
    JWT_ALGORITHMS_ALLOWED: "RS256, ES256",
  });
  assert.deepEqual(config.JWT_ALGORITHMS_ALLOWED, ["RS256", "ES256"]);
});
