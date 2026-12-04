/**
 * Amendment A1 acceptance A40 and A41 (task 26.3, R61, R5).
 * Every case runs the real createApp with a TestAuthProvider. Verifier-level cases live
 * in libs/backend/common/src/auth/auth-provider.test.ts.
 */
import assert from "node:assert/strict";
import {
  createHmac,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

const PATH = "/api/v1/me"; // answered by the Gateway itself
const USER_ID = "00000000-0000-4000-8000-0000000000a4";

const b64 = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** Builds a compact JWT by hand so any header can be forged. */
function forge(
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
  signer: (input: string) => string,
): string {
  const input = `${b64(header)}.${b64(claims)}`;
  return `${input}.${signer(input)}`;
}

const claimsFor = (provider: TestAuthProvider): Record<string, unknown> => ({
  sub: USER_ID,
  role: "authenticated",
  iss: provider.issuer,
  aud: provider.audience,
  exp: 4_102_444_800,
});

interface Ctx {
  provider: TestAuthProvider;
  get: (token: string) => Promise<{ status: number; code: unknown }>;
}

async function withGateway(
  options: { minRefreshIntervalSeconds?: number },
  run: (ctx: Ctx) => Promise<void>,
): Promise<void> {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  });
  const logger = createLogger({
    service: "api-gateway",
    level: "silent",
    write: () => undefined,
  });
  const { metrics } = createObservability(config);
  // A fixed clock keeps the minimum refresh interval from ever elapsing.
  const provider = await TestAuthProvider.create({
    now: () => 1_700_000_000_000,
    ...options,
  });
  const organizationServiceClient = new StubOrganizationServiceClient();
  organizationServiceClient.setSnapshot(USER_ID, {
    accountStatus: "ACTIVE",
    platformRoles: ["PLATFORM_ADMIN"],
    memberships: [],
  });
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    authProvider: provider,
    organizationServiceClient,
  });
  const gateway = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  try {
    await run({
      provider,
      get: async (token) => {
        const res = await fetch(`${url}${PATH}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const body = (await res.json().catch(() => ({}))) as {
          error?: { code?: unknown };
        };
        return { status: res.status, code: body.error?.code };
      },
    });
  } finally {
    gateway.closeAllConnections();
    await new Promise<void>((r) => gateway.close(() => r()));
  }
}

/** A server that counts every request, standing in for an attacker-controlled key URL. */
async function withTrap(
  run: (trap: { url: string; hits: () => number }) => Promise<void>,
): Promise<void> {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits += 1;
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run({ url, hits: () => hits });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const unauthenticated = { status: 401, code: "UNAUTHENTICATED" };

describe("A40: forged token headers are refused", () => {
  test("a valid token is accepted (control)", async () => {
    await withGateway({}, async ({ provider, get }) => {
      const token = await provider.issueToken({ sub: USER_ID });
      assert.equal((await get(token)).status, 200);
    });
  });

  test("HS256 signed with the public key text as secret gives 401 with no key fetch", async () => {
    await withGateway({}, async ({ provider, get }) => {
      const [jwk] = provider.jwks().keys;
      assert.ok(jwk);
      const pem = createPublicKey({ key: jwk, format: "jwk" })
        .export({ type: "spki", format: "pem" })
        .toString();
      const secrets = [
        pem,
        JSON.stringify(jwk),
        JSON.stringify(provider.jwks()),
      ];
      for (const secret of secrets) {
        for (const alg of ["HS256", "HS384", "HS512"]) {
          const digest = `sha${alg.slice(2)}`;
          const token = forge(
            { alg, kid: provider.currentKid },
            claimsFor(provider),
            (input) =>
              createHmac(digest, secret).update(input).digest("base64url"),
          );
          assert.deepEqual(await get(token), unauthenticated);
        }
      }
      assert.equal(provider.jwksLoadCount, 0);
    });
  });

  test("alg none gives 401 with no key fetch", async () => {
    await withGateway({}, async ({ provider, get }) => {
      for (const alg of ["none", "None", "NONE"]) {
        const token = forge(
          { alg, kid: provider.currentKid },
          claimsFor(provider),
          () => "",
        );
        assert.deepEqual(await get(token), unauthenticated);
      }
      assert.equal(provider.jwksLoadCount, 0);
    });
  });

  test("jku, x5u and jwk headers give 401 and the referenced location is never contacted", async () => {
    await withTrap(async (trap) => {
      await withGateway({}, async ({ provider, get }) => {
        const attacker = generateKeyPairSync("ec", { namedCurve: "P-256" });
        const attackerJwk = attacker.publicKey.export({ format: "jwk" });
        const headers = [
          { jku: `${trap.url}/jwks.json` },
          { x5u: `${trap.url}/cert.pem` },
          { jwk: { ...attackerJwk, kid: "attacker" } },
        ];
        for (const extra of headers) {
          // The known kid proves the cached key wins. The attacker kid proves
          // the embedded or referenced key is not adopted.
          for (const kid of [provider.currentKid, "attacker"]) {
            const token = forge(
              { alg: "ES256", kid, ...extra },
              claimsFor(provider),
              (input) =>
                sign("sha256", Buffer.from(input), {
                  key: attacker.privateKey,
                  dsaEncoding: "ieee-p1363",
                }).toString("base64url"),
            );
            assert.deepEqual(await get(token), unauthenticated);
          }
        }
        assert.equal(trap.hits(), 0);
      });
    });
  });
});

describe("A41: unknown kid flood is bounded by the refresh interval", () => {
  const flood = async (provider: TestAuthProvider, get: Ctx["get"]) => {
    for (let i = 0; i < 25; i += 1) {
      const token = await provider.issueToken({
        signWithUnpublishedKey: true,
        kid: `unknown-${i}`,
      });
      assert.deepEqual(await get(token), unauthenticated);
    }
  };

  test("a warm cache and 25 unknown kids cause no further JWKS fetch", async () => {
    await withGateway(
      { minRefreshIntervalSeconds: 30 },
      async ({ provider, get }) => {
        assert.equal(
          (await get(await provider.issueToken({ sub: USER_ID }))).status,
          200,
        );
        assert.equal(provider.jwksLoadCount, 1);
        await flood(provider, get);
        assert.equal(provider.jwksLoadCount, 1);
      },
    );
  });

  test("a cold cache and 25 unknown kids cause at most one JWKS fetch", async () => {
    await withGateway(
      { minRefreshIntervalSeconds: 30 },
      async ({ provider, get }) => {
        await flood(provider, get);
        assert.ok(provider.jwksLoadCount <= 1);
      },
    );
  });

  test("a legitimate token still verifies after the flood", async () => {
    await withGateway(
      { minRefreshIntervalSeconds: 30 },
      async ({ provider, get }) => {
        await flood(provider, get);
        const token = await provider.issueToken({ sub: USER_ID });
        assert.equal((await get(token)).status, 200);
      },
    );
  });
});
