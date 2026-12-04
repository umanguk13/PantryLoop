import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ConfigError, loadConfig } from "@pantryloop/backend-common";
import { policyFromConfig, serviceConfigSchema } from "../src/config/config.ts";
import { RESERVATION_POLICY_ENV_VARS } from "../src/modules/reservation/infrastructure/policy/policy-config.ts";

const BASE = {
  SERVICE_NAME: "reservation-service",
  PORT: "3004",
  NODE_ENV: "test",
};

test("starts with only base variables: policy values stay unset, list bounds use engineering defaults", () => {
  const policy = policyFromConfig(loadConfig(serviceConfigSchema, BASE));
  assert.equal(policy.deadlineGraceMinutes, undefined);
  assert.equal(policy.expiryPollIntervalMs, undefined);
  assert.equal(policy.pickupWindowMinutes, undefined);
  assert.equal(policy.noShowAppealWindowHours, undefined);
  assert.equal(policy.consentPolicyVersion, undefined);
  assert.equal(policy.listDefaultLimit, 20);
  assert.equal(policy.listMaxLimit, 100);
});

test("empty policy variables count as unset", () => {
  const env: Record<string, string> = { ...BASE };
  for (const name of RESERVATION_POLICY_ENV_VARS) env[name] = "";
  const policy = policyFromConfig(loadConfig(serviceConfigSchema, env));
  assert.equal(policy.expiryPollIntervalMs, undefined);
  assert.equal("pickupWindowMinutes" in policy, false);
});

test("each policy variable can be unset independently without acquiring a default", () => {
  const configured: Record<
    (typeof RESERVATION_POLICY_ENV_VARS)[number],
    string
  > = {
    RESERVATION_DEADLINE_GRACE_MINUTES: "1",
    RESERVATION_EXPIRY_POLL_INTERVAL_MS: "60000",
    RESERVATION_PICKUP_WINDOW_MINUTES: "1",
    RESERVATION_NO_SHOW_APPEAL_WINDOW_HOURS: "1",
    RESERVATION_CONSENT_POLICY_VERSION: "policy-v1",
  };
  const policyFields: Record<
    (typeof RESERVATION_POLICY_ENV_VARS)[number],
    string
  > = {
    RESERVATION_DEADLINE_GRACE_MINUTES: "deadlineGraceMinutes",
    RESERVATION_EXPIRY_POLL_INTERVAL_MS: "expiryPollIntervalMs",
    RESERVATION_PICKUP_WINDOW_MINUTES: "pickupWindowMinutes",
    RESERVATION_NO_SHOW_APPEAL_WINDOW_HOURS: "noShowAppealWindowHours",
    RESERVATION_CONSENT_POLICY_VERSION: "consentPolicyVersion",
  };
  for (const name of RESERVATION_POLICY_ENV_VARS) {
    const policy = policyFromConfig(
      loadConfig(serviceConfigSchema, {
        ...BASE,
        ...configured,
        [name]: "",
      }),
    );
    assert.equal(
      policy[policyFields[name] as keyof typeof policy],
      undefined,
      `${name} must remain unset`,
    );
    for (const otherName of RESERVATION_POLICY_ENV_VARS) {
      if (otherName !== name) {
        assert.notEqual(
          policy[policyFields[otherName] as keyof typeof policy],
          undefined,
          `${otherName} must remain configured`,
        );
      }
    }
  }
});

test("a configured policy value is passed through", () => {
  const policy = policyFromConfig(
    loadConfig(serviceConfigSchema, {
      ...BASE,
      RESERVATION_PICKUP_WINDOW_MINUTES: "45",
    }),
  );
  assert.equal(policy.pickupWindowMinutes, 45);
});

for (const [name, value] of [
  ["SUPABASE_JWKS_URL", "not a url"],
  ["DONATION_SERVICE_URL", "nope"],
  ["ORGANIZATION_SERVICE_URL", "nope"],
  ["MATCHING_SERVICE_URL", "nope"],
  ["SERVICE_IDENTITY_PUBLIC_KEYS", "{not json"],
  ["JWT_ALGORITHMS_ALLOWED", "HS256"],
  ["RESERVATION_LIST_MAX_LIMIT", "0"],
  ["RESERVATION_EXPIRY_POLL_INTERVAL_MS", "abc"],
] as const) {
  test(`invalid ${name} refuses start`, () => {
    assert.throws(
      () => loadConfig(serviceConfigSchema, { ...BASE, [name]: value }),
      ConfigError,
    );
  });
}

test("default limit above max limit refuses start", () => {
  assert.throws(
    () =>
      loadConfig(serviceConfigSchema, {
        ...BASE,
        RESERVATION_LIST_DEFAULT_LIMIT: "50",
        RESERVATION_LIST_MAX_LIMIT: "10",
      }),
    ConfigError,
  );
});

test(".env.example holds no value for any policy variable", () => {
  const lines = readFileSync(
    new URL("../../../../.env.example", import.meta.url),
    "utf8",
  ).split(/\r?\n/);
  for (const name of RESERVATION_POLICY_ENV_VARS) {
    const line = lines.find((l) => l.startsWith(`${name}=`));
    assert.ok(line !== undefined, `${name} placeholder missing`);
    assert.equal(
      line.slice(name.length + 1).trim(),
      "",
      `${name} must be empty`,
    );
  }
});
