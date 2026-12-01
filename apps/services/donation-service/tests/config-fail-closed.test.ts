import assert from "node:assert/strict";
import { test } from "node:test";
import { buildErrorEnvelope, loadConfig } from "@pantryloop/backend-common";
import { validateErrorEnvelope } from "@pantryloop/contracts";
import { policyFromConfig, serviceConfigSchema } from "../src/config/config.ts";
import type { DonationPolicyConfig } from "../src/modules/donation/infrastructure/policy/policy-config.ts";
import * as errors from "../src/modules/donation/presentation/errors.ts";

const BASE = {
  SERVICE_NAME: "donation-service",
  PORT: "3002",
  NODE_ENV: "test",
};

/** Test-only values so every policy field can be set. They are not product defaults. */
const FULL: ReadonlyArray<
  readonly [string, keyof DonationPolicyConfig, string]
> = [
  ["DONATION_CATEGORY_CATALOG", "categoryCatalog", "test-a,test-b"],
  ["DONATION_UNIT_CATALOG", "unitCatalog", "test-u"],
  ["DONATION_FOOD_CONDITION_CATALOG", "foodConditionCatalog", "test-c"],
  ["DONATION_ALLERGEN_CATALOG", "allergenCatalog", "test-al"],
  ["DONATION_STORAGE_CATALOG", "storageCatalog", "test-s"],
  ["DONATION_HANDLING_CATALOG", "handlingCatalog", "test-h"],
  [
    "DONATION_PUBLIC_COORDINATE_PRECISION_METERS",
    "publicCoordinatePrecisionMeters",
    "500",
  ],
  [
    "DONATION_DECLARATION_POLICY_VERSION",
    "declarationPolicyVersion",
    "test-v1",
  ],
  [
    "DONATION_IMAGE_ALLOWED_CONTENT_TYPES",
    "imageAllowedContentTypes",
    "image/test",
  ],
  ["DONATION_IMAGE_MAX_BYTES", "imageMaxBytes", "1024"],
  ["DONATION_IMAGE_MAX_COUNT_PER_DONATION", "imageMaxCountPerDonation", "3"],
  ["DONATION_IMAGE_SIGNED_URL_TTL_SECONDS", "imageSignedUrlTtlSeconds", "60"],
];

const fullEnv = Object.fromEntries(
  FULL.map(([name, , value]) => [name, value]),
);

test("with every policy value set, every policy field is defined", () => {
  const policy = policyFromConfig(
    loadConfig(serviceConfigSchema, { ...BASE, ...fullEnv }),
  );
  for (const [, key] of FULL) {
    assert.notEqual(policy[key], undefined, `${key} should be defined`);
  }
});

for (const [name, key] of FULL) {
  test(`unsetting only ${name} still starts and leaves only ${key} undefined`, () => {
    const env: Record<string, string> = { ...BASE, ...fullEnv };
    delete env[name];
    const policy = policyFromConfig(loadConfig(serviceConfigSchema, env));
    assert.equal(policy[key], undefined);
    for (const [, otherKey] of FULL) {
      if (otherKey !== key) {
        assert.notEqual(
          policy[otherKey],
          undefined,
          `${otherKey} should stay defined`,
        );
      }
    }
    // Engineering values keep their defaults.
    assert.equal(policy.listDefaultLimit, 20);
    assert.equal(policy.listMaxLimit, 100);
    assert.equal(policy.expirationSweepIntervalSeconds, 60);
  });
}

test("POLICY_NOT_CONFIGURED envelope contains correlationId and is contract-valid", () => {
  const error = errors.policyNotConfigured();
  const envelope = buildErrorEnvelope(
    error.code,
    error.message,
    "corr-policy-1",
    error.details,
  );
  assert.equal(error.code, "POLICY_NOT_CONFIGURED");
  assert.equal(envelope.error.code, "POLICY_NOT_CONFIGURED");
  assert.equal(envelope.error.correlationId, "corr-policy-1");
  assert.deepEqual(validateErrorEnvelope(envelope), { valid: true });
});

test("every error factory envelope carries the supplied correlationId", () => {
  const factories: Array<() => ReturnType<typeof errors.policyNotConfigured>> =
    [
      errors.invalidStateTransition,
      errors.editLockedByReservation,
      errors.donationNotEditable,
      errors.imageRejected,
      errors.storageUnavailable,
      errors.upstreamUnavailable,
      errors.idempotencyKeyRequired,
    ];
  for (const make of factories) {
    const error = make();
    const envelope = buildErrorEnvelope(
      error.code,
      error.message,
      "corr-all-1",
      error.details,
    );
    assert.equal(envelope.error.correlationId, "corr-all-1", error.code);
  }
});
