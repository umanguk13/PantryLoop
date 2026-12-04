import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ConfigError,
  loadConfig,
  loadConfigOrExit,
} from "@pantryloop/backend-common";
import { policyFromConfig, serviceConfigSchema } from "../src/config/config.ts";
import { DONATION_POLICY_ENV_VARS } from "../src/modules/donation/infrastructure/policy/policy-config.ts";

const BASE = {
  SERVICE_NAME: "donation-service",
  PORT: "3002",
  NODE_ENV: "test",
};

test("starts with no policy value set and reports every policy field unset", () => {
  const config = loadConfig(serviceConfigSchema, BASE);
  const policy = policyFromConfig(config);
  assert.equal(policy.categoryCatalog, undefined);
  assert.equal(policy.unitCatalog, undefined);
  assert.equal(policy.publicCoordinatePrecisionMeters, undefined);
  assert.equal(policy.declarationPolicyVersion, undefined);
  assert.equal(policy.imageMaxBytes, undefined);
  assert.equal(policy.imageSignedUrlTtlSeconds, undefined);
});

test("empty policy variables count as unset", () => {
  const env = Object.fromEntries(DONATION_POLICY_ENV_VARS.map((n) => [n, ""]));
  const policy = policyFromConfig(
    loadConfig(serviceConfigSchema, { ...BASE, ...env }),
  );
  assert.equal(policy.categoryCatalog, undefined);
  assert.equal(policy.imageMaxCountPerDonation, undefined);
});

test("engineering values default and only they carry defaults", () => {
  const policy = policyFromConfig(loadConfig(serviceConfigSchema, BASE));
  assert.equal(policy.listDefaultLimit, 20);
  assert.equal(policy.listMaxLimit, 100);
  assert.equal(policy.expirationSweepIntervalSeconds, 60);
});

test("supplied policy values are parsed", () => {
  const policy = policyFromConfig(
    loadConfig(serviceConfigSchema, {
      ...BASE,
      DONATION_CATEGORY_CATALOG: "a, b",
      DONATION_IMAGE_MAX_BYTES: "1024",
    }),
  );
  assert.deepEqual([...(policy.categoryCatalog ?? [])], ["a", "b"]);
  assert.equal(policy.imageMaxBytes, 1024);
});

const invalid: Array<[string, Record<string, string>]> = [
  ["JWKS URL", { SUPABASE_JWKS_URL: "not a url" }],
  ["Organization Service URL", { ORGANIZATION_SERVICE_URL: "nope" }],
  ["Supabase URL", { SUPABASE_URL: "nope" }],
  ["service identity keys", { SERVICE_IDENTITY_PUBLIC_KEYS: "{not json" }],
  ["list max limit", { DONATION_LIST_MAX_LIMIT: "0" }],
  ["sweep interval", { DONATION_EXPIRATION_SWEEP_INTERVAL_SECONDS: "abc" }],
  [
    "default above max",
    { DONATION_LIST_DEFAULT_LIMIT: "500", DONATION_LIST_MAX_LIMIT: "100" },
  ],
];

for (const [name, env] of invalid) {
  test(`invalid technical value refuses start: ${name}`, () => {
    assert.throws(
      () => loadConfig(serviceConfigSchema, { ...BASE, ...env }),
      ConfigError,
    );
    let exitCode: number | undefined;
    const lines: string[] = [];
    const exit = ((code: number) => {
      exitCode = code;
      return undefined as never;
    }) as (code: number) => never;
    loadConfigOrExit(serviceConfigSchema, {
      env: { ...BASE, ...env },
      exit,
      write: (line) => lines.push(line),
    });
    assert.equal(exitCode, 1);
    assert.equal(lines.length, 1);
  });
}

test("a supplied but invalid policy value refuses start", () => {
  assert.throws(
    () =>
      loadConfig(serviceConfigSchema, {
        ...BASE,
        DONATION_IMAGE_MAX_BYTES: "-5",
      }),
    ConfigError,
  );
});

test(".env.example holds no value for any policy variable", () => {
  const text = readFileSync(
    new URL("../../../../.env.example", import.meta.url),
    "utf8",
  );
  const lines = text.split(/\r?\n/);
  for (const name of DONATION_POLICY_ENV_VARS) {
    const line = lines.find((l) => l.startsWith(`${name}=`));
    assert.ok(line !== undefined, `${name} placeholder missing`);
    assert.equal(
      line.slice(name.length + 1).trim(),
      "",
      `${name} must be empty`,
    );
  }
});
