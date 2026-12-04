import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ConfigError,
  loadConfig,
  loadConfigOrExit,
} from "@pantryloop/backend-common";
import { policyFromConfig, serviceConfigSchema } from "../src/config/config.ts";
import { NOTIFICATION_POLICY_ENV_VARS } from "../src/modules/notification/infrastructure/policy/policy-config.ts";

const BASE = {
  SERVICE_NAME: "notification-service",
  PORT: "3006",
  NODE_ENV: "test",
};

test("unset policies stay unset while engineering pagination has bounds", () => {
  const policy = policyFromConfig(loadConfig(serviceConfigSchema, BASE));
  assert.equal(policy.defaultChannelEnabled, undefined);
  assert.equal(policy.fallbackLocale, undefined);
  assert.equal(policy.listDefaultLimit, 20);
  assert.equal(policy.listMaxLimit, 100);
});

test("configured category values preserve false without filling absent categories", () => {
  const policy = policyFromConfig(
    loadConfig(serviceConfigSchema, {
      ...BASE,
      NOTIFICATION_DEFAULT_CHANNEL_ENABLED: '{"SYSTEM":false}',
      NOTIFICATION_FALLBACK_LOCALE: "en",
    }),
  );
  assert.deepEqual(policy.defaultChannelEnabled, { SYSTEM: false });
  assert.equal(policy.fallbackLocale, "en");
});

test("startup exits without echoing invalid technical values", () => {
  const lines: string[] = [];
  let exitCode: number | undefined;
  assert.throws(
    () =>
      loadConfigOrExit(serviceConfigSchema, {
        env: { ...BASE, SUPABASE_JWKS_URL: "invalid-sensitive-value" },
        exit: (code): never => {
          exitCode = code;
          throw new Error("exit");
        },
        write: (line) => lines.push(line),
      }),
    { message: "exit" },
  );
  assert.equal(exitCode, 1);
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.includes("invalid-sensitive-value"), false);
});

for (const env of [
  { SUPABASE_JWKS_URL: "invalid" },
  { JWT_ALGORITHMS_ALLOWED: "HS256" },
  {
    NOTIFICATION_LIST_DEFAULT_LIMIT: "101",
    NOTIFICATION_LIST_MAX_LIMIT: "100",
  },
  { CONSUMER_MAX_RETRIES: "-1" },
  { CONSUMER_BACKOFF_MS: "0" },
  { RATE_LIMIT_SENSITIVE_MAX: "0" },
  { RATE_LIMIT_SENSITIVE_WINDOW_SECONDS: "0" },
  { NOTIFICATION_DEFAULT_CHANNEL_ENABLED: '{"SYSTEM":"false"}' },
  { NOTIFICATION_DEFAULT_CHANNEL_ENABLED: '{"UNKNOWN":true}' },
  { NOTIFICATION_DEFAULT_CHANNEL_ENABLED: "{" },
]) {
  test(`invalid configuration is rejected: ${Object.keys(env).join(", ")}`, () => {
    assert.throws(
      () => loadConfig(serviceConfigSchema, { ...BASE, ...env }),
      ConfigError,
    );
  });
}

test("example policy settings are empty", () => {
  const lines = readFileSync(
    new URL("../../../../.env.example", import.meta.url),
    "utf8",
  ).split(/\r?\n/);
  for (const name of NOTIFICATION_POLICY_ENV_VARS) {
    const line = lines.find((entry) => entry.startsWith(`${name}=`));
    assert.equal(line, `${name}=`);
  }
});
