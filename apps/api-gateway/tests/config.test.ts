import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import {
  collectConfigWarnings,
  serviceConfigSchema,
} from "../src/config/config.ts";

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

test("Amendment A1 settings are optional with no invented defaults", () => {
  const config = loadConfig(serviceConfigSchema, {
    ...base,
    TRUSTED_PROXY_HOPS: "",
    RABBITMQ_URL: "",
  });
  for (const key of [
    "TRUSTED_PROXY_HOPS",
    "JWKS_REFRESH_MIN_INTERVAL_SECONDS",
    "JWKS_FETCH_TIMEOUT_MS",
    "BODY_LIMIT_UPLOAD_DOCUMENT_BYTES",
    "BODY_LIMIT_UPLOAD_IMAGE_BYTES",
    "BODY_LIMIT_UPLOAD_EVIDENCE_BYTES",
    "UPSTREAM_TIMEOUT_AI_MS",
    "UPSTREAM_TIMEOUT_UPLOAD_MS",
    "RABBITMQ_URL",
  ] as const) {
    assert.equal(config[key], undefined, key);
  }
});

test("Amendment A1 settings parse and reject invalid values", () => {
  const config = loadConfig(serviceConfigSchema, {
    ...base,
    TRUSTED_PROXY_HOPS: "2",
    JWKS_REFRESH_MIN_INTERVAL_SECONDS: "30",
    JWKS_FETCH_TIMEOUT_MS: "2000",
    BODY_LIMIT_UPLOAD_IMAGE_BYTES: "1024",
    UPSTREAM_TIMEOUT_UPLOAD_MS: "20000",
    RABBITMQ_URL: "amqp://localhost:5672",
  });
  assert.equal(config.TRUSTED_PROXY_HOPS, 2);
  assert.equal(config.JWKS_REFRESH_MIN_INTERVAL_SECONDS, 30);
  assert.equal(config.JWKS_FETCH_TIMEOUT_MS, 2000);
  assert.equal(config.BODY_LIMIT_UPLOAD_IMAGE_BYTES, 1024);
  assert.equal(config.UPSTREAM_TIMEOUT_UPLOAD_MS, 20000);
  assert.equal(config.RABBITMQ_URL, "amqp://localhost:5672");
  for (const env of [
    { TRUSTED_PROXY_HOPS: "-1" },
    { TRUSTED_PROXY_HOPS: "abc" },
    { BODY_LIMIT_UPLOAD_DOCUMENT_BYTES: "0" },
    { UPSTREAM_TIMEOUT_AI_MS: "5" },
    { RABBITMQ_URL: "not a url" },
  ]) {
    assert.throws(() => loadConfig(serviceConfigSchema, { ...base, ...env }));
  }
});

test("warns when the AI timeout is below the default upstream timeout", () => {
  const warn = (env: Record<string, string>) =>
    collectConfigWarnings(loadConfig(serviceConfigSchema, { ...base, ...env }));
  assert.equal(warn({ UPSTREAM_TIMEOUT_AI_MS: "1000" }).length, 1);
  assert.equal(warn({}).length, 0);
  assert.equal(warn({ UPSTREAM_TIMEOUT_AI_MS: "5000" }).length, 0);
  assert.equal(
    warn({ UPSTREAM_TIMEOUT_MS: "1000", UPSTREAM_TIMEOUT_AI_MS: "30000" })
      .length,
    0,
  );
});
