import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import { serviceConfigSchema } from "../../src/config/config.ts";
import {
  buildAuthProvider,
  buildServiceIdentityVerifier,
} from "../../src/modules/matching/presentation/middleware/auth-factories.ts";

const BASE = {
  SERVICE_NAME: "matching-service",
  PORT: "3003",
  NODE_ENV: "test",
};

test("config accepts the JWT settings and rejects HMAC and none algorithms", () => {
  const config = loadConfig(serviceConfigSchema, {
    ...BASE,
    SUPABASE_JWKS_URL: "https://auth.test.invalid/jwks.json",
    SUPABASE_JWT_ISSUER: "https://auth.test.invalid/auth/v1",
    SUPABASE_JWT_AUDIENCE: "authenticated",
    JWT_ALGORITHMS_ALLOWED: "ES256, RS256",
    JWKS_CACHE_TTL_SECONDS: "600",
  });
  assert.deepEqual(config.JWT_ALGORITHMS_ALLOWED, ["ES256", "RS256"]);
  assert.equal(config.JWKS_CACHE_TTL_SECONDS, 600);
  for (const bad of ["HS256", "none"]) {
    assert.throws(() =>
      loadConfig(serviceConfigSchema, {
        ...BASE,
        JWT_ALGORITHMS_ALLOWED: bad,
      }),
    );
  }
});

test("buildAuthProvider fails closed (503 provider unavailable) when settings are incomplete", async () => {
  const provider = buildAuthProvider(loadConfig(serviceConfigSchema, BASE));
  await assert.rejects(
    provider.verifyAccessToken("any"),
    (error: Error) =>
      error.name.includes("AuthProviderUnavailable") ||
      error.constructor.name === "AuthProviderUnavailableError",
  );
});

test("buildAuthProvider builds a real provider from complete settings", () => {
  const provider = buildAuthProvider(
    loadConfig(serviceConfigSchema, {
      ...BASE,
      SUPABASE_JWKS_URL: "https://auth.test.invalid/jwks.json",
      SUPABASE_JWT_ISSUER: "https://auth.test.invalid/auth/v1",
      SUPABASE_JWT_AUDIENCE: "authenticated",
      JWT_ALGORITHMS_ALLOWED: "ES256",
      JWKS_CACHE_TTL_SECONDS: "600",
    }),
  );
  assert.equal(typeof provider.verifyAccessToken, "function");
});

test("buildServiceIdentityVerifier with no keys refuses every token", async () => {
  const verifier = buildServiceIdentityVerifier(
    loadConfig(serviceConfigSchema, BASE),
  );
  await assert.rejects(
    verifier.verify("a.b.c", {
      audience: "matching-service",
      scopes: ["matching:evaluate"],
    }),
  );
});
