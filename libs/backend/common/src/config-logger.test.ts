import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  baseConfigSchema,
  ConfigError,
  loadConfig,
  loadConfigOrExit,
  REDACTED,
  redact,
  runWithCorrelationId,
} from "./index.ts";
import { capturingLogger } from "./test-helpers.ts";

test("loadConfig applies defaults and coerces PORT", () => {
  const config = loadConfig(baseConfigSchema, {
    SERVICE_NAME: "donation-service",
    PORT: "4002",
  });
  assert.equal(config.PORT, 4002);
  assert.equal(config.LOG_LEVEL, "info");
  assert.equal(config.METRICS_ENABLED, true);
});

test("loadConfig throws ConfigError naming variables but not values", () => {
  const secret = "super-secret-value-123";
  const schema = baseConfigSchema.extend({ DB_URL: z.url() });
  assert.throws(
    () =>
      loadConfig(schema, {
        SERVICE_NAME: "x",
        PORT: "0",
        DB_URL: secret,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.ok(error.issues.some((i) => i.startsWith("PORT")));
      assert.ok(error.issues.some((i) => i.startsWith("DB_URL")));
      assert.ok(!error.message.includes(secret));
      return true;
    },
  );
});

test("loadConfigOrExit blocks startup with exit code 1 on invalid config", () => {
  const written: string[] = [];
  let exitCode: number | undefined;
  const exit = ((code: number) => {
    exitCode = code;
    throw new Error("exit called");
  }) as (code: number) => never;
  assert.throws(() =>
    loadConfigOrExit(baseConfigSchema, {
      env: { PORT: "abc" },
      exit,
      write: (line) => written.push(line),
    }),
  );
  assert.equal(exitCode, 1);
  assert.match(written.join(""), /refusing to start/);
});

test("logger writes JSON lines with service, level and correlation id", () => {
  const { logger, lines } = capturingLogger("donation-service");
  runWithCorrelationId("abc-123", () => logger.info("hello", { orderId: 7 }));
  assert.equal(lines.length, 1);
  assert.deepEqual(
    { ...lines[0], time: undefined },
    {
      level: "info",
      time: undefined,
      service: "donation-service",
      msg: "hello",
      correlationId: "abc-123",
      orderId: 7,
    },
  );
});

test("logger never emits tokens, addresses, phones or emails", () => {
  const { logger, raw } = capturingLogger();
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl";
  logger.info(`login by ria@example.org with Bearer ${jwt}`, {
    authorization: `Bearer ${jwt}`,
    accessToken: jwt,
    pickupAddress: "12 MG Road, Ahmedabad",
    exactAddress: { line1: "12 MG Road" },
    contactPhone: "+91 98765 43210",
    note: "call +91 98765 43210 or mail ria@example.org",
    nested: { deep: { email: "a@b.co", dbUrl: "postgres://user:pw@host/db" } },
    err: new Error("failed for ria@example.org"),
  });
  const out = raw.join("\n");
  for (const leak of [
    jwt,
    "12 MG Road",
    "98765",
    "ria@example.org",
    "a@b.co",
    ":pw@",
    "Error:",
  ]) {
    assert.ok(!out.includes(leak), `leaked ${leak}`);
  }
  assert.ok(out.includes(REDACTED));
});

test("logger respects level and caller fields cannot overwrite reserved keys", () => {
  const { logger, lines } = capturingLogger();
  const quiet = logger.child({ component: "x" });
  quiet.info("kept", { level: "fake", service: "fake", msg: "fake" });
  assert.equal(lines[0]?.["level"], "info");
  assert.equal(lines[0]?.["service"], "test-service");
  assert.equal(lines[0]?.["msg"], "kept");
  assert.equal(lines[0]?.["component"], "x");
});

test("redact does not mutate its input and survives cycles", () => {
  const input: Record<string, unknown> = { password: "p", ok: 1 };
  input["self"] = input;
  const out = redact(input) as Record<string, unknown>;
  assert.equal(input["password"], "p");
  assert.equal(out["password"], REDACTED);
  assert.equal(out["self"], "[CIRCULAR]");
});

test("redact removes service identity private keys from structured fields", () => {
  const out = redact({
    SERVICE_IDENTITY_PRIVATE_KEY: "synthetic-test-key",
    privateKeyPem: "synthetic-test-key",
  }) as Record<string, unknown>;
  assert.equal(out["SERVICE_IDENTITY_PRIVATE_KEY"], REDACTED);
  assert.equal(out["privateKeyPem"], REDACTED);
});
