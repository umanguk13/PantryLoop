import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createOrganizationPolicyConfig } from "../src/modules/organization/infrastructure/policy/policy-config.ts";

const BASE = { SERVICE_NAME: "organization-service", PORT: "3001" };

const POLICY_VARIABLES = [
  "ORG_PUBLIC_COORDINATE_PRECISION_METERS",
  "ORG_INVITATION_LIFETIME_SECONDS",
  "ORG_INVITATION_FAILED_ATTEMPT_LIMIT",
  "ORG_SERVICE_AREA_MAX_RADIUS_METERS",
  "ORG_SERVICE_AREA_MAX_VERTICES",
  "ORG_SERVICE_AREA_MAX_PER_ORGANIZATION",
  "ORG_VERIFICATION_DOCUMENT_REQUIREMENTS",
  "ORG_VERIFICATION_ALLOWED_CONTENT_TYPES",
  "ORG_VERIFICATION_MAX_DOCUMENT_BYTES",
  "ORG_CONSENT_POLICY_VERSIONS",
  "STORAGE_SIGNED_URL_TTL_SECONDS",
];

test("startup succeeds with every policy value unset and leaves them undefined", () => {
  const policy = createOrganizationPolicyConfig(
    loadConfig(serviceConfigSchema, BASE),
  );
  assert.deepEqual(Object.keys(policy).sort(), [
    "listDefaultLimit",
    "listMaxLimit",
  ]);
  assert.equal(policy.listDefaultLimit, 20);
  assert.equal(policy.listMaxLimit, 100);
});

test("configured policy values are exposed through the policy config", () => {
  const policy = createOrganizationPolicyConfig(
    loadConfig(serviceConfigSchema, {
      ...BASE,
      ORG_INVITATION_LIFETIME_SECONDS: "3600",
      ORG_VERIFICATION_ALLOWED_CONTENT_TYPES: "application/pdf, image/png",
      ORG_VERIFICATION_DOCUMENT_REQUIREMENTS: '{"NGO":["REGISTRATION"]}',
    }),
  );
  assert.equal(policy.invitationLifetimeSeconds, 3600);
  assert.deepEqual(policy.verificationAllowedContentTypes, [
    "application/pdf",
    "image/png",
  ]);
  assert.deepEqual(policy.verificationDocumentRequirements, {
    NGO: ["REGISTRATION"],
  });
});

test("empty policy variables count as unset", () => {
  const env = Object.fromEntries(POLICY_VARIABLES.map((name) => [name, ""]));
  const policy = createOrganizationPolicyConfig(
    loadConfig(serviceConfigSchema, { ...BASE, ...env }),
  );
  assert.deepEqual(Object.keys(policy).sort(), [
    "listDefaultLimit",
    "listMaxLimit",
  ]);
});

const INVALID_TECHNICAL: Record<string, string>[] = [
  { SUPABASE_JWKS_URL: "not a url" },
  { SUPABASE_URL: "not a url" },
  { INVITATION_CODE_HASH_SECRET: "too-short" },
  { STORAGE_BUCKET_VERIFICATION_DOCUMENTS: "Bad Bucket!" },
  { SERVICE_IDENTITY_PUBLIC_KEYS: "{not json" },
  { ORG_LIST_DEFAULT_LIMIT: "0" },
  { ORG_LIST_DEFAULT_LIMIT: "200", ORG_LIST_MAX_LIMIT: "100" },
];

for (const invalid of INVALID_TECHNICAL) {
  test(`invalid technical value refuses start: ${Object.keys(invalid).join(",")}`, () => {
    assert.throws(() =>
      loadConfig(serviceConfigSchema, { ...BASE, ...invalid }),
    );
  });
}

test("invalid configuration does not echo secret values", () => {
  assert.throws(
    () =>
      loadConfig(serviceConfigSchema, {
        ...BASE,
        INVITATION_CODE_HASH_SECRET: "short-secret-value",
      }),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("INVITATION_CODE_HASH_SECRET") &&
      !error.message.includes("short-secret-value"),
  );
});

test(".env.example holds no value for any policy variable", () => {
  const text = readFileSync(
    new URL("../../../../.env.example", import.meta.url),
    "utf8",
  );
  for (const name of POLICY_VARIABLES) {
    const lines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith(`${name}=`));
    assert.ok(lines.length >= 1, `${name} missing from .env.example`);
    for (const line of lines) {
      assert.equal(line, `${name}=`, `${name} must have no value`);
    }
  }
});
