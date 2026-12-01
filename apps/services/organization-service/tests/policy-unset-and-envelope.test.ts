import assert from "node:assert/strict";
import { test } from "node:test";
import { buildErrorEnvelope, loadConfig } from "@pantryloop/backend-common";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createOrganizationPolicyConfig } from "../src/modules/organization/infrastructure/policy/policy-config.ts";
import * as errors from "../src/modules/organization/presentation/errors.ts";

const BASE = { SERVICE_NAME: "organization-service", PORT: "3001" };

/** Environment variable -> policy field, with a valid value for each. */
const POLICY: ReadonlyArray<readonly [string, string, string]> = [
  [
    "ORG_PUBLIC_COORDINATE_PRECISION_METERS",
    "publicCoordinatePrecisionMeters",
    "100",
  ],
  ["ORG_INVITATION_LIFETIME_SECONDS", "invitationLifetimeSeconds", "3600"],
  ["ORG_INVITATION_FAILED_ATTEMPT_LIMIT", "invitationFailedAttemptLimit", "5"],
  ["ORG_SERVICE_AREA_MAX_RADIUS_METERS", "serviceAreaMaxRadiusMeters", "50000"],
  ["ORG_SERVICE_AREA_MAX_VERTICES", "serviceAreaMaxVertices", "50"],
  [
    "ORG_SERVICE_AREA_MAX_PER_ORGANIZATION",
    "serviceAreaMaxPerOrganization",
    "10",
  ],
  [
    "ORG_VERIFICATION_DOCUMENT_REQUIREMENTS",
    "verificationDocumentRequirements",
    '{"NGO":["REGISTRATION"]}',
  ],
  [
    "ORG_VERIFICATION_ALLOWED_CONTENT_TYPES",
    "verificationAllowedContentTypes",
    "application/pdf",
  ],
  [
    "ORG_VERIFICATION_MAX_DOCUMENT_BYTES",
    "verificationMaxDocumentBytes",
    "1048576",
  ],
  ["ORG_CONSENT_POLICY_VERSIONS", "consentPolicyVersions", '{"TERMS":"v1"}'],
  ["STORAGE_SIGNED_URL_TTL_SECONDS", "storageSignedUrlTtlSeconds", "300"],
];

const ALL_SET: Record<string, string> = Object.fromEntries(
  POLICY.map(([name, , value]) => [name, value]),
);

test("with every policy variable set, every policy field is present", () => {
  const policy = createOrganizationPolicyConfig(
    loadConfig(serviceConfigSchema, { ...BASE, ...ALL_SET }),
  ) as Record<string, unknown>;
  for (const [, field] of POLICY) {
    assert.notEqual(policy[field], undefined, `${field} should be set`);
  }
});

for (const [name, field] of POLICY) {
  test(`startup succeeds with only ${name} unset; ${field} stays undefined`, () => {
    const { [name]: _removed, ...rest } = ALL_SET;
    const policy = createOrganizationPolicyConfig(
      loadConfig(serviceConfigSchema, { ...BASE, ...rest }),
    ) as Record<string, unknown>;
    assert.equal(policy[field], undefined);
    assert.ok(!(field in policy), `${field} key should be omitted`);
    for (const [, other] of POLICY) {
      if (other !== field) {
        assert.notEqual(policy[other], undefined, `${other} should remain set`);
      }
    }
    assert.equal(policy["listDefaultLimit"], 20);
    assert.equal(policy["listMaxLimit"], 100);
  });
}

const ERROR_FACTORIES = Object.entries(errors).filter(
  ([, value]) => typeof value === "function",
) as Array<[string, () => import("@pantryloop/backend-common").AppError]>;

test("error factories are discovered", () => {
  assert.ok(ERROR_FACTORIES.length >= 15);
});

for (const [name, factory] of ERROR_FACTORIES) {
  test(`${name} envelope carries the correlationId`, () => {
    const error = factory();
    const envelope = buildErrorEnvelope(
      error.code,
      error.message,
      "corr-xyz-789",
      error.details,
    );
    assert.equal(envelope.error.correlationId, "corr-xyz-789");
    assert.equal(envelope.error.code, error.code);
    assert.equal(typeof envelope.error.message, "string");
  });
}
