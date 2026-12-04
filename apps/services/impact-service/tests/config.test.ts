import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ConfigError,
  loadConfig,
  loadConfigOrExit,
} from "@pantryloop/backend-common";
import { policyFromConfig, serviceConfigSchema } from "../src/config/config.ts";
import { IMPACT_POLICY_ENV_VARS } from "../src/modules/impact/infrastructure/policy/policy-config.ts";

const BASE = {
  SERVICE_NAME: "impact-service",
  PORT: "3007",
  NODE_ENV: "test",
};

test("unset report-range policies stay unset while pagination has engineering bounds", () => {
  const policy = policyFromConfig(loadConfig(serviceConfigSchema, BASE));
  assert.equal(policy.maxReportRangeDays, undefined);
  assert.equal(policy.defaultReportRangeDays, undefined);
  assert.equal(policy.listDefaultLimit, 20);
  assert.equal(policy.listMaxLimit, 100);
});

test("configured report-range values are carried through unchanged", () => {
  const policy = policyFromConfig(
    loadConfig(serviceConfigSchema, {
      ...BASE,
      IMPACT_MAX_REPORT_RANGE_DAYS: "366",
      IMPACT_DEFAULT_REPORT_RANGE_DAYS: "30",
    }),
  );
  assert.equal(policy.maxReportRangeDays, 366);
  assert.equal(policy.defaultReportRangeDays, 30);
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
  { IMPACT_LIST_DEFAULT_LIMIT: "101", IMPACT_LIST_MAX_LIMIT: "100" },
  { IMPACT_MAX_REPORT_RANGE_DAYS: "0" },
  { IMPACT_DEFAULT_REPORT_RANGE_DAYS: "-1" },
  {
    IMPACT_MAX_REPORT_RANGE_DAYS: "30",
    IMPACT_DEFAULT_REPORT_RANGE_DAYS: "31",
  },
]) {
  test(`invalid configuration is rejected: ${Object.keys(env).join(", ")}`, () => {
    assert.throws(
      () => loadConfig(serviceConfigSchema, { ...BASE, ...env }),
      ConfigError,
    );
  });
}

// One policy field unset at a time still starts (fail-closed happens at the route).
for (const env of [
  { IMPACT_MAX_REPORT_RANGE_DAYS: "30" },
  { IMPACT_DEFAULT_REPORT_RANGE_DAYS: "7" },
]) {
  test(`a single configured policy value starts: ${Object.keys(env).join(", ")}`, () => {
    const policy = policyFromConfig(
      loadConfig(serviceConfigSchema, { ...BASE, ...env }),
    );
    assert.equal(
      (policy.maxReportRangeDays ?? policy.defaultReportRangeDays) !==
        undefined,
      true,
    );
  });
}

test("example policy settings are empty", () => {
  const lines = readFileSync(
    new URL("../../../../.env.example", import.meta.url),
    "utf8",
  ).split(/\r?\n/);
  for (const name of IMPACT_POLICY_ENV_VARS) {
    const line = lines.find((entry) => entry.startsWith(`${name}=`));
    assert.equal(line, `${name}=`);
  }
});
