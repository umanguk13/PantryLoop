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
  ORGANIZATION_METRIC_LABELS,
} from "../src/observability/observability.ts";

// PL-003 task 15.4.
const BASE_ENV = {
  SERVICE_NAME: "organization-service",
  PORT: "3001",
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
};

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

async function withApp(
  env: Record<string, string>,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const config = loadConfig(serviceConfigSchema, { ...BASE_ENV, ...env });
  const { logger, metrics } = createObservability(config);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: buildDependencyChecks(config),
    isShuttingDown: () => false,
    checkTimeoutMs: 500,
  });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test("all proposed metrics are registered with their documented names", () => {
  const config = loadConfig(serviceConfigSchema, BASE_ENV);
  const { metrics } = createObservability(config);
  const text = metrics.render();
  for (const name of Object.keys(ORGANIZATION_METRIC_LABELS)) {
    assert.match(text, new RegExp(`# TYPE ${name} `), name);
  }
  assert.match(text, /# TYPE organization_outbox_unpublished gauge/);
  assert.match(text, /# TYPE organization_request_duration_seconds histogram/);
});

test("metric label sets are exactly the documented ones and carry no identifiers", () => {
  const config = loadConfig(serviceConfigSchema, BASE_ENV);
  const { metrics, organization } = createObservability(config);
  organization.requests.inc({
    route: "/api/v1/organizations/:id",
    status: "200",
  });
  organization.requestDuration.observe(0.01, {
    route: "/api/v1/organizations/:id",
  });
  organization.statusTransitions.inc({ from: "PENDING", to: "VERIFIED" });
  organization.invitationFailures.inc();
  organization.documentRejections.inc({ reason: "UNSUPPORTED_TYPE" });
  organization.outboxUnpublished.set(3);
  organization.denied.inc({ reason: "TENANT_MISMATCH" });
  organization.policyUnconfigured.inc({ policy: "ORG_INVITATION_TTL_SECONDS" });
  const text = metrics.render();
  for (const [name, labels] of Object.entries(ORGANIZATION_METRIC_LABELS)) {
    const lines = text
      .split("\n")
      .filter(
        (l) =>
          l.startsWith(`${name}{`) ||
          l.startsWith(`${name} `) ||
          l.startsWith(`${name}_`),
      )
      .filter((l) => !l.startsWith("#"));
    assert.ok(lines.length > 0, `${name} has a sample`);
    for (const line of lines) {
      const found = [...line.matchAll(/([a-z_]+)="/g)]
        .map((m) => m[1] as string)
        .filter((k) => k !== "le");
      assert.deepEqual(found.sort(), [...labels].sort(), line);
    }
  }
  assert.match(text, /^organization_outbox_unpublished 3$/m);
  assert.doesNotMatch(text, /(user|org|email)(_?id)?="/i);
});

test("readiness is degraded when Storage is down and the database is up", async () => {
  const db = await listeningPort();
  const storage = await closedPort();
  try {
    await withApp(
      {
        ORGANIZATION_DATABASE_URL: `postgresql://u:p@127.0.0.1:${db.port}/d`,
        SUPABASE_URL: `http://127.0.0.1:${storage}`,
      },
      async (url) => {
        const res = await fetch(`${url}/ready`);
        const body = (await res.json()) as {
          status: string;
          checks: Record<string, string>;
        };
        assert.equal(res.status, 200);
        assert.equal(body.status, "degraded");
        assert.equal(body.checks["database"], "up");
        assert.equal(body.checks["storage"], "down");
      },
    );
  } finally {
    db.close();
  }
});

test("readiness is ok with Storage and database up, and down only when the database is down", async () => {
  const db = await listeningPort();
  const storage = await listeningPort();
  const deadDb = await closedPort();
  try {
    await withApp(
      {
        ORGANIZATION_DATABASE_URL: `postgresql://u:p@127.0.0.1:${db.port}/d`,
        SUPABASE_URL: `http://127.0.0.1:${storage.port}`,
      },
      async (url) => {
        const body = (await (await fetch(`${url}/ready`)).json()) as {
          status: string;
        };
        assert.equal(body.status, "ok");
      },
    );
    await withApp(
      {
        ORGANIZATION_DATABASE_URL: `postgresql://u:p@127.0.0.1:${deadDb}/d`,
        SUPABASE_URL: `http://127.0.0.1:${storage.port}`,
      },
      async (url) => {
        const res = await fetch(`${url}/ready`);
        const body = (await res.json()) as { status: string };
        assert.equal(res.status, 503);
        assert.equal(body.status, "fail");
      },
    );
  } finally {
    db.close();
    storage.close();
  }
});
