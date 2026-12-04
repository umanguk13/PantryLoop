import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import {
  createLogger,
  errorHandler,
  loadConfig,
} from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { StubOwnerClients } from "../../src/modules/fulfillment/infrastructure/clients/index.ts";
import {
  authenticateUser,
  buildAuthProvider,
  buildServiceIdentityVerifier,
} from "../../src/modules/fulfillment/presentation/middleware/auth.ts";

const config = loadConfig(serviceConfigSchema, {
  SERVICE_NAME: "fulfillment-service",
  PORT: "3005",
  NODE_ENV: "test",
});
const auth: AuthProvider = {
  verifyAccessToken: async () => ({
    userId: "user",
    provider: "supabase",
    claims: { role: "PLATFORM_ADMIN" },
    expiresAt: 9999999999,
  }),
};

test("user authentication uses current account state rather than claims and fails closed", async () => {
  const clients = new StubOwnerClients();
  const app = express();
  app.get("/", authenticateUser(auth, clients), (_req, res) =>
    res.json(res.locals["fulfillmentActor"]),
  );
  app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
  const server = app.listen(0);
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal(
      (await fetch(url, { headers: { authorization: "Bearer token" } })).status,
      403,
    );
    clients.accounts.set("user", { active: true, platformAdmin: false });
    const response = await fetch(url, {
      headers: { authorization: "Bearer token" },
    });
    assert.deepEqual(await response.json(), {
      userId: "user",
      platformAdmin: false,
    });
    clients.account = async () => {
      throw new Error("sensitive cause");
    };
    const failure = await fetch(url, {
      headers: { authorization: "Bearer token" },
    });
    assert.equal(failure.status, 503);
    assert.doesNotMatch(await failure.text(), /sensitive cause/);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("unconfigured authentication and service identities fail closed", async () => {
  await assert.rejects(buildAuthProvider(config).verifyAccessToken("token"));
  await assert.rejects(
    buildServiceIdentityVerifier(config).verify("token", {
      audience: "fulfillment-service",
      scopes: ["fulfillment:read-snapshot"],
    }),
  );
});
