import assert from "node:assert/strict";
import type { Server } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { buildDependencyChecks } from "../src/observability/dependency-checks.ts";
import {
  createObservability,
  DONATION_METRIC_LABELS,
} from "../src/observability/observability.ts";

function config(env: Record<string, string>) {
  return loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "donation-service",
    PORT: "3002",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...env,
  });
}

async function listeningPort(): Promise<{ port: number; close: () => void }> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => server.close(),
  };
}

async function closedPort(): Promise<number> {
  const { port, close } = await listeningPort();
  close();
  return port;
}

async function ready(
  env: Record<string, string>,
): Promise<{ status: number; body: { status: string; checks: object } }> {
  const cfg = config(env);
  const { logger, metrics } = createObservability(cfg);
  const app = createApp({
    config: cfg,
    logger,
    metrics,
    checks: buildDependencyChecks(cfg),
    isShuttingDown: () => false,
    checkTimeoutMs: 500,
  });
  const server = await new Promise<Server>((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/ready`);
    return {
      status: res.status,
      body: (await res.json()) as { status: string; checks: object },
    };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test("metrics are registered with the documented names and label sets only", () => {
  const { donationMetrics, metrics } = createObservability(config({}));
  const m = donationMetrics;
  const labelSets = {
    donation_operations_total: ["operation", "outcome"],
    donation_operation_duration_seconds: ["operation"],
    donation_storage_operations_total: ["operation", "outcome"],
    donation_organization_calls_total: ["outcome"],
    donation_expiration_sweeps_total: ["outcome"],
    donation_consumed_events_total: ["event_type", "outcome"],
    donation_outbox_publishes_total: ["outcome"],
  };
  assert.deepEqual(DONATION_METRIC_LABELS, labelSets);

  m.operations.inc({ operation: "create", outcome: "success" });
  m.operationDuration.observe(0.01, { operation: "create" });
  m.storageOperations.inc({ operation: "upload", outcome: "failure" });
  m.organizationCalls.inc({ outcome: "failure" });
  m.expirationSweeps.inc({ outcome: "success" });
  m.consumedEvents.inc({ event_type: "DonationReserved", outcome: "applied" });
  m.outboxPublishes.inc({ outcome: "success" });

  const text = metrics.render();
  for (const [name, labels] of Object.entries(labelSets)) {
    const suffix = name.endsWith("_seconds") ? "_count" : "";
    const line = text
      .split("\n")
      .find((l) => l.startsWith(`${name}${suffix}{`));
    assert.ok(line, `${name} missing`);
    const found = [...line.matchAll(/(\w+)="/g)].map((x) => x[1]);
    assert.deepEqual(found, labels, name);
  }
  const identifying =
    /(organization_id|org_id|user_id|donation_id|image_id|reservation_id)=/;
  assert.doesNotMatch(text, identifying);
});

test("readiness is degraded when storage is down and the database is up", async () => {
  const db = await listeningPort();
  const dead = await closedPort();
  try {
    const { status, body } = await ready({
      DONATION_DATABASE_URL: `postgresql://127.0.0.1:${db.port}`,
      SUPABASE_URL: `http://127.0.0.1:${dead}`,
    });
    assert.equal(status, 200);
    assert.equal(body.status, "degraded");
    assert.deepEqual(body.checks, { database: "up", storage: "down" });
  } finally {
    db.close();
  }
});

test("readiness is degraded when the Organization Service is down and the database is up", async () => {
  const db = await listeningPort();
  const dead = await closedPort();
  try {
    const { status, body } = await ready({
      DONATION_DATABASE_URL: `postgresql://127.0.0.1:${db.port}`,
      ORGANIZATION_SERVICE_URL: `http://127.0.0.1:${dead}`,
    });
    assert.equal(status, 200);
    assert.equal(body.status, "degraded");
    assert.deepEqual(body.checks, {
      database: "up",
      "organization-service": "down",
    });
  } finally {
    db.close();
  }
});

test("readiness is ok when storage and the Organization Service are up", async () => {
  const db = await listeningPort();
  const st = await listeningPort();
  const org = await listeningPort();
  try {
    const { status, body } = await ready({
      DONATION_DATABASE_URL: `postgresql://127.0.0.1:${db.port}`,
      SUPABASE_URL: `http://127.0.0.1:${st.port}`,
      ORGANIZATION_SERVICE_URL: `http://127.0.0.1:${org.port}`,
    });
    assert.equal(status, 200);
    assert.equal(body.status, "ok");
  } finally {
    db.close();
    st.close();
    org.close();
  }
});

test("readiness fails only when the database is down", async () => {
  const st = await listeningPort();
  const org = await listeningPort();
  const dead = await closedPort();
  try {
    const { status, body } = await ready({
      DONATION_DATABASE_URL: `postgresql://127.0.0.1:${dead}`,
      SUPABASE_URL: `http://127.0.0.1:${st.port}`,
      ORGANIZATION_SERVICE_URL: `http://127.0.0.1:${org.port}`,
    });
    assert.equal(status, 503);
    assert.equal(body.status, "fail");
    assert.deepEqual(body.checks, {
      database: "down",
      storage: "up",
      "organization-service": "up",
    });
  } finally {
    st.close();
    org.close();
  }
});
