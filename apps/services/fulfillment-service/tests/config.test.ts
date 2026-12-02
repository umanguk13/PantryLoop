import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ConfigError,
  isSensitiveKey,
  loadConfig,
} from "@pantryloop/backend-common";
import { policyFromConfig, serviceConfigSchema } from "../src/config/config.ts";
import { FULFILLMENT_POLICY_ENV_VARS } from "../src/modules/fulfillment/infrastructure/policy/policy-config.ts";

const BASE = {
  SERVICE_NAME: "fulfillment-service",
  PORT: "3005",
  NODE_ENV: "test",
};
const configured = {
  OTP_FORMAT: "NUMERIC_6",
  OTP_TTL_SECONDS: "120",
  OTP_MAX_ATTEMPTS: "3",
  FULFILLMENT_LOCATION_GRANT_TTL_SECONDS: "60",
  FULFILLMENT_DELIVERY_SELF_ASSIGNMENT_ENABLED: "false",
  FULFILLMENT_EVIDENCE_MAX_BYTES: "1000",
  FULFILLMENT_EVIDENCE_ALLOWED_CONTENT_TYPES: "image/png,image/jpeg",
  STORAGE_SIGNED_URL_TTL_SECONDS: "30",
  FULFILLMENT_MATERIAL_DISCREPANCY_THRESHOLD: "0",
};

test("unset policies preserve skeleton startup without inventing policy defaults", () => {
  const policy = policyFromConfig(loadConfig(serviceConfigSchema, BASE));
  assert.deepEqual(policy, { listDefaultLimit: 20, listMaxLimit: 100 });
});

for (const name of FULFILLMENT_POLICY_ENV_VARS) {
  test(`unset ${name} disables only its dependent policy`, () => {
    const policy = policyFromConfig(
      loadConfig(serviceConfigSchema, { ...BASE, ...configured, [name]: " " }),
    );
    const otpMissing = [
      "OTP_FORMAT",
      "OTP_TTL_SECONDS",
      "OTP_MAX_ATTEMPTS",
    ].includes(name);
    const evidenceMissing = [
      "FULFILLMENT_EVIDENCE_MAX_BYTES",
      "FULFILLMENT_EVIDENCE_ALLOWED_CONTENT_TYPES",
      "STORAGE_SIGNED_URL_TTL_SECONDS",
    ].includes(name);
    assert.equal(policy.otp === undefined, otpMissing);
    assert.equal(policy.evidence === undefined, evidenceMissing);
    assert.equal(
      policy.locationGrantTtlSeconds === undefined,
      name === "FULFILLMENT_LOCATION_GRANT_TTL_SECONDS",
    );
    assert.equal(
      policy.deliverySelfAssignmentEnabled === undefined,
      name === "FULFILLMENT_DELIVERY_SELF_ASSIGNMENT_ENABLED",
    );
    assert.equal(
      policy.materialDiscrepancyThreshold === undefined,
      name === "FULFILLMENT_MATERIAL_DISCREPANCY_THRESHOLD",
    );
  });
}

test("configured false and zero remain explicit and complete grouped policies are exposed", () => {
  const policy = policyFromConfig(
    loadConfig(serviceConfigSchema, { ...BASE, ...configured }),
  );
  assert.equal(policy.deliverySelfAssignmentEnabled, false);
  assert.equal(policy.materialDiscrepancyThreshold, 0);
  assert.deepEqual(policy.otp, {
    format: "NUMERIC_6",
    ttlSeconds: 120,
    maxAttempts: 3,
  });
  assert.deepEqual(policy.evidence, {
    maxSizeBytes: 1000,
    allowedContentTypes: ["image/png", "image/jpeg"],
    signedUrlTtlSeconds: 30,
  });
});

for (const [name, value] of [
  ["DONATION_SERVICE_URL", "not-a-url"],
  ["ORGANIZATION_SERVICE_URL", "file:///private"],
  ["RESERVATION_SERVICE_URL", "ftp://localhost"],
  ["SUPABASE_JWKS_URL", "invalid"],
  ["SUPABASE_JWT_ISSUER", "invalid"],
  ["JWT_ALGORITHMS_ALLOWED", "HS256"],
  ["JWT_ALGORITHMS_ALLOWED", "none"],
  ["OTP_HASH_SECRET", "short"],
  ["SERVICE_IDENTITY_PRIVATE_KEY", "not-a-key"],
  ["SERVICE_IDENTITY_PUBLIC_KEYS", "{invalid"],
  ["SERVICE_IDENTITY_PUBLIC_KEYS", "{}"],
  ["SERVICE_IDENTITY_PUBLIC_KEYS", '{"service":"not-a-key"}'],
  ["FULFILLMENT_LIST_MAX_LIMIT", "0"],
  ["OTP_MAX_ATTEMPTS", "1.5"],
  ["OTP_TTL_SECONDS", "-1"],
  ["OTP_FORMAT", "unsupported"],
  ["RATE_LIMIT_SENSITIVE_MAX", "0"],
  ["RATE_LIMIT_SENSITIVE_WINDOW_SECONDS", "0"],
  ["FULFILLMENT_EVIDENCE_ALLOWED_CONTENT_TYPES", "image/png,"],
  ["FULFILLMENT_DELIVERY_SELF_ASSIGNMENT_ENABLED", "yes"],
  ["FULFILLMENT_LOCATION_GRANT_TTL_SECONDS", "0"],
  ["FULFILLMENT_MATERIAL_DISCREPANCY_THRESHOLD", "-1"],
  ["STORAGE_BUCKET_FULFILLMENT_EVIDENCE", "PUBLIC_BUCKET"],
] as const) {
  test(`invalid ${name} refuses startup`, () => {
    assert.throws(
      () => loadConfig(serviceConfigSchema, { ...BASE, [name]: value }),
      ConfigError,
    );
  });
}

test("service identity accepts ES256 keys including rotation, but rejects RSA material", () => {
  const ec = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const config = loadConfig(serviceConfigSchema, {
    ...BASE,
    SERVICE_IDENTITY_PRIVATE_KEY: ec.privateKey,
    SERVICE_IDENTITY_PUBLIC_KEYS: JSON.stringify({
      "api-gateway": [{ kid: "local", publicKey: ec.publicKey }],
    }),
  });
  assert.ok(config.SERVICE_IDENTITY_PUBLIC_KEYS);
  const rsa = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  assert.throws(
    () =>
      loadConfig(serviceConfigSchema, {
        ...BASE,
        SERVICE_IDENTITY_PRIVATE_KEY: rsa.privateKey,
      }),
    ConfigError,
  );
});

test("pagination default cannot exceed the maximum", () => {
  assert.throws(
    () =>
      loadConfig(serviceConfigSchema, {
        ...BASE,
        FULFILLMENT_LIST_DEFAULT_LIMIT: "30",
        FULFILLMENT_LIST_MAX_LIMIT: "20",
      }),
    ConfigError,
  );
});

test("example environment leaves every fulfillment policy unset and OTP secret is redacted", () => {
  const lines = readFileSync(
    new URL("../../../../.env.example", import.meta.url),
    "utf8",
  ).split(/\r?\n/);
  for (const name of FULFILLMENT_POLICY_ENV_VARS) {
    const entries = lines.filter((line) => line.startsWith(`${name}=`));
    assert.equal(entries.length, 1, `${name} must have one placeholder`);
    assert.equal(entries[0]?.slice(name.length + 1).trim(), "");
  }
  assert.equal(isSensitiveKey("OTP_HASH_SECRET"), true);
});
