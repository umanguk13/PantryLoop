import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import { serviceConfigSchema } from "../src/config/config.ts";

const base = {
  NODE_ENV: "test",
  SERVICE_NAME: "api-gateway",
  PORT: "3000",
};

test("new gateway settings are optional and empty values count as unset", () => {
  const config = loadConfig(serviceConfigSchema, {
    ...base,
    CORS_ALLOWED_ORIGINS: "",
    RATE_LIMIT_GENERAL_MAX: "",
    DONATION_SERVICE_URL: "",
    SERVICE_IDENTITY_PUBLIC_KEYS: "",
  });
  assert.equal(config.CORS_ALLOWED_ORIGINS, undefined);
  assert.equal(config.RATE_LIMIT_GENERAL_MAX, undefined);
  assert.equal(config.DONATION_SERVICE_URL, undefined);
  assert.equal(config.UPSTREAM_TIMEOUT_MS, 5000);
});

test("parses lists, numbers, key map and cookie settings", () => {
  const config = loadConfig(serviceConfigSchema, {
    ...base,
    CORS_ALLOWED_ORIGINS: "https://app.example.test, capacitor://localhost",
    JWT_ALGORITHMS_ALLOWED: "RS256,ES256",
    JWT_CLOCK_SKEW_SECONDS: "30",
    RATE_LIMIT_SENSITIVE_WINDOW_SECONDS: "60",
    RATE_LIMIT_SENSITIVE_MAX: "10",
    UPSTREAM_TIMEOUT_SENSITIVE_MS: "2000",
    SERVICE_IDENTITY_PUBLIC_KEYS: '{"api-gateway":"pk"}',
    AUTH_COOKIE_SAME_SITE: "lax",
    IMPACT_SERVICE_URL: "http://impact-service:3007",
  });
  assert.deepEqual(config.CORS_ALLOWED_ORIGINS, [
    "https://app.example.test",
    "capacitor://localhost",
  ]);
  assert.deepEqual(config.JWT_ALGORITHMS_ALLOWED, ["RS256", "ES256"]);
  assert.equal(config.JWT_CLOCK_SKEW_SECONDS, 30);
  assert.equal(config.RATE_LIMIT_SENSITIVE_MAX, 10);
  assert.equal(config.UPSTREAM_TIMEOUT_SENSITIVE_MS, 2000);
  assert.deepEqual(config.SERVICE_IDENTITY_PUBLIC_KEYS, {
    "api-gateway": "pk",
  });
  assert.equal(config.AUTH_COOKIE_SAME_SITE, "lax");
});

test("rejects wildcard origins, none/HMAC algorithms and bad key JSON without echoing values", () => {
  for (const env of [
    { CORS_ALLOWED_ORIGINS: "*" },
    { CORS_ALLOWED_ORIGINS: "https://a.example.test/path" },
    { JWT_ALGORITHMS_ALLOWED: "none" },
    { JWT_ALGORITHMS_ALLOWED: "HS256" },
    { SERVICE_IDENTITY_PUBLIC_KEYS: "not-json-secret" },
    { AUTH_COOKIE_SAME_SITE: "bogus" },
  ]) {
    assert.throws(
      () => loadConfig(serviceConfigSchema, { ...base, ...env }),
      (error: Error) => !error.message.includes("not-json-secret"),
    );
  }
});
