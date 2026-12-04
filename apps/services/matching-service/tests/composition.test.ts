// PL-006 task 11.1: the composition root. The projection rebuild fails closed when a setting that has no default
// is unset, runs in the background otherwise, and logs its failures by name and code only. The runtime refuses
// to start without the runtime-role database URL and never puts that URL in a message.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { AppError, createLogger, loadConfig } from "@pantryloop/backend-common";
import {
  buildBackgroundRebuild,
  createMatchingServiceRuntime,
} from "../src/composition.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { messagingOptionsFromConfig } from "../src/messaging/runtime.ts";
import type { MatchingUnitOfWork } from "../src/modules/matching/infrastructure/prisma/repositories.ts";
import { ProjectionStalenessGauge } from "../src/observability/projection-staleness.ts";

const pem = String(
  generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
    format: "pem",
    type: "pkcs8",
  }),
);

const FULL = {
  ORGANIZATION_SERVICE_URL: "http://127.0.0.1:1",
  DONATION_SERVICE_URL: "http://127.0.0.1:2",
  SERVICE_IDENTITY_PRIVATE_KEY: pem,
  MATCHING_REBUILD_BATCH_SIZE: "50",
  MATCHING_DONATION_COORDINATE_PRECISION_METERS: "500",
};

function config(env: Record<string, string> = {}) {
  return loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "matching-service",
    PORT: "3003",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...env,
  });
}

function capture() {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    service: "matching-service",
    level: "debug",
    write: (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    },
  });
  return { lines, logger };
}

/** A unit of work that fails every call, so a started rebuild ends at once without touching a database. */
const failingUow = {
  run: () => Promise.reject(new Error("database is down")),
} as unknown as MatchingUnitOfWork;

const without = (key: keyof typeof FULL): Record<string, string> => {
  const { [key]: _omitted, ...rest } = FULL;
  void _omitted;
  return rest;
};

async function rejectionOf(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof AppError, "expected an AppError");
    return error;
  }
  throw new assert.AssertionError({ message: "expected a rejection" });
}

test("an unset batch size, URL, key or precision fails the rebuild closed with 503 and fetches nothing", async () => {
  const cases: [string, "donation" | "organization", Record<string, string>][] =
    [
      ["batch size", "donation", without("MATCHING_REBUILD_BATCH_SIZE")],
      ["batch size", "organization", without("MATCHING_REBUILD_BATCH_SIZE")],
      ["signing key", "organization", without("SERVICE_IDENTITY_PRIVATE_KEY")],
      ["organization URL", "organization", without("ORGANIZATION_SERVICE_URL")],
      ["donation URL", "donation", without("DONATION_SERVICE_URL")],
      [
        "coordinate precision",
        "donation",
        without("MATCHING_DONATION_COORDINATE_PRECISION_METERS"),
      ],
      ["everything", "donation", {}],
    ];
  for (const [what, target, env] of cases) {
    let fetched = 0;
    let started = 0;
    const { logger, lines } = capture();
    const background = buildBackgroundRebuild({
      config: config(env),
      uow: {
        run: () => {
          started += 1;
          return Promise.reject(new Error("must not run"));
        },
      } as unknown as MatchingUnitOfWork,
      logger,
      fetch: () => {
        fetched += 1;
        return Promise.reject(new Error("must not fetch"));
      },
    });
    const error = await rejectionOf(
      background.rebuild(target, { userId: "admin-1" }),
    );
    assert.equal(error.status, 503, `${what} (${target})`);
    assert.equal(error.code, "REBUILD_NOT_CONFIGURED", `${what} (${target})`);
    await background.settled();
    assert.equal(fetched, 0, `${what} (${target}) fetched`);
    assert.equal(started, 0, `${what} (${target}) started a run`);
    assert.deepEqual(lines, []);
  }
});

test("a configured rebuild is accepted at once and a background failure is logged by name only", async () => {
  for (const target of ["donation", "organization"] as const) {
    const { logger, lines } = capture();
    const background = buildBackgroundRebuild({
      config: config(FULL),
      uow: failingUow,
      logger,
    });
    const result = await background.rebuild(target, { userId: "admin-1" });
    assert.deepEqual(result, { accepted: true });
    await background.settled();
    const failure = lines.find(
      (line) => line["msg"] === "projection rebuild failed",
    );
    assert.ok(failure !== undefined, `${target}: no failure was logged`);
    assert.equal(failure["target"], target);
    assert.equal(failure["error"], "Error");
    // The failure is reported by name, never by message, URL or key.
    const text = JSON.stringify(lines);
    assert.ok(!text.includes("database is down"));
    assert.ok(!text.includes("BEGIN PRIVATE KEY"));
    assert.ok(!text.includes("127.0.0.1"));
  }
});

test("the runtime refuses to start without the runtime-role database URL, and its message carries no URL", () => {
  const { logger } = capture();
  const staleness = new ProjectionStalenessGauge();
  assert.throws(
    () => createMatchingServiceRuntime(config(), { logger, staleness }),
    /MATCHING_DATABASE_URL is required/,
  );
  const migrationUrl =
    "postgresql://matching_mig:very-secret-password@127.0.0.1:5432/pantryloop?schema=matching";
  assert.throws(
    () =>
      createMatchingServiceRuntime(
        config({ MATCHING_DATABASE_URL: migrationUrl }),
        { logger, staleness },
      ),
    (error: unknown) =>
      error instanceof Error &&
      /runtime role/.test(error.message) &&
      !error.message.includes("very-secret-password") &&
      !error.message.includes("127.0.0.1"),
  );
});

test("messaging options: none without RABBITMQ_URL, otherwise queue, exchange and the outbox store", () => {
  const { logger } = capture();
  const outboxStore = {
    fetchUnsent: () => Promise.resolve([]),
    markSent: () => Promise.resolve(),
  };
  assert.equal(
    messagingOptionsFromConfig(config(), {
      uow: failingUow,
      logger,
      outboxStore,
    }),
    undefined,
  );
  const options = messagingOptionsFromConfig(
    config({ RABBITMQ_URL: "amqp://u:p@127.0.0.1:5672" }),
    { uow: failingUow, logger, outboxStore },
  );
  assert.equal(options?.queue, "matching.events");
  assert.equal(options?.exchange, "pantryloop.events");
  assert.equal(options?.outboxStore, outboxStore);
});
