import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { JwksAuthProvider, loadConfig } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import { serviceConfigSchema } from "../src/config/config.ts";
import {
  buildDependencyChecks,
  jwksDependencyCheck,
  organizationServiceDependencyCheck,
  rabbitmqDependencyCheck,
} from "../src/observability/dependency-checks.ts";

/** Provider whose JWKS endpoint can be switched on and off, with an injectable clock. */
function makeProvider(ttlSeconds: number) {
  const state = { reachable: true, now: 1_000_000 };
  const provider = new JwksAuthProvider({
    jwksUrl: "http://127.0.0.1:1/jwks",
    issuer: "https://issuer.test",
    audience: "authenticated",
    algorithms: ["ES256"],
    clockSkewSeconds: 0,
    cacheTtlSeconds: ttlSeconds,
    minRefreshIntervalSeconds: 0,
    nodeEnv: "test",
    now: () => state.now,
    loadJwks: () => {
      if (!state.reachable) return Promise.reject(new Error("unreachable"));
      return Promise.resolve({
        keys: [{ kty: "EC", crv: "P-256", kid: "k1", x: "x", y: "y" }],
      });
    },
  });
  return { state, provider };
}

test("jwks check is critical and named jwks", () => {
  const { provider } = makeProvider(60);
  const check = jwksDependencyCheck(provider);
  assert.equal(check?.name, "jwks");
  assert.equal(check?.critical, true);
});

test("jwks check passes when the endpoint is reachable", async () => {
  const { provider } = makeProvider(60);
  assert.equal(await jwksDependencyCheck(provider)?.check(), true);
});

test("jwks check passes while unreachable if an unexpired cached key exists", async () => {
  const { provider, state } = makeProvider(60);
  const check = jwksDependencyCheck(provider);
  assert.equal(await check?.check(), true);
  state.reachable = false;
  state.now += 30_000;
  assert.equal(await check?.check(), true);
});

test("jwks check fails when unreachable and no unexpired cached key exists", async () => {
  const { provider, state } = makeProvider(60);
  const check = jwksDependencyCheck(provider);
  assert.equal(await check?.check(), true);
  state.reachable = false;
  state.now += 61_000;
  assert.equal(await check?.check(), false);
});

test("jwks check fails when unreachable from a cold cache", async () => {
  const { provider, state } = makeProvider(60);
  state.reachable = false;
  assert.equal(await jwksDependencyCheck(provider)?.check(), false);
});

test("no jwks check is added for a provider that is not JWKS-backed", () => {
  const stub: AuthProvider = {
    verifyAccessToken: () => Promise.resolve({ reason: "invalid" }),
  };
  assert.equal(jwksDependencyCheck(stub), undefined);
});

// Task 25.2: Organization Service (critical) and RabbitMQ (non-critical).

function configWith(env: Record<string, string>) {
  return loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...env,
  });
}

/** A port that nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

test("no organization-service or rabbitmq check when their URLs are not set", () => {
  assert.equal(organizationServiceDependencyCheck(undefined), undefined);
  assert.equal(rabbitmqDependencyCheck(undefined), undefined);
  assert.deepEqual(
    buildDependencyChecks(configWith({})).map((c) => c.name),
    [],
  );
});

test("organization-service is critical and rabbitmq is non-critical", () => {
  const checks = buildDependencyChecks(
    configWith({
      ORGANIZATION_SERVICE_URL: "http://127.0.0.1:4001",
      RABBITMQ_URL: "amqp://u:p@127.0.0.1:5672",
    }),
  );
  const byName = new Map(checks.map((c) => [c.name, c.critical]));
  assert.equal(byName.get("organization-service"), true);
  assert.equal(byName.get("rabbitmq"), false);
});

test("no downstream service other than organization-service is probed", () => {
  const checks = buildDependencyChecks(
    configWith({
      ORGANIZATION_SERVICE_URL: "http://127.0.0.1:4001",
      DONATION_SERVICE_URL: "http://127.0.0.1:4002",
      MATCHING_SERVICE_URL: "http://127.0.0.1:4003",
    }),
  );
  assert.deepEqual(
    checks.map((c) => c.name),
    ["organization-service"],
  );
});

test("rabbitmq check is false for an unreachable broker and true for a reachable one", async () => {
  const down = await closedPort();
  const downCheck = rabbitmqDependencyCheck(`amqp://u:p@127.0.0.1:${down}`);
  assert.equal(await downCheck?.check(), false);

  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const upCheck = rabbitmqDependencyCheck(`amqp://u:p@127.0.0.1:${port}`);
    assert.equal(await upCheck?.check(), true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("organization-service check is false when the service is unreachable", async () => {
  const down = await closedPort();
  const check = organizationServiceDependencyCheck(`http://127.0.0.1:${down}`);
  assert.equal(await check?.check(), false);
});
