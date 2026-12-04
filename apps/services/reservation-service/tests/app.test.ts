import assert from "node:assert/strict";
import type { Server } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import fc from "fast-check";
import type { DependencyCheck } from "@pantryloop/backend-common";
import { validateErrorEnvelope } from "@pantryloop/contracts";
import { createApp } from "../src/app.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { buildDependencyChecks } from "../src/observability/dependency-checks.ts";
import { createObservability } from "../src/observability/observability.ts";

const SERVICE = "reservation-service";

interface Options {
  readonly env?: Record<string, string>;
  readonly checks?: DependencyCheck[];
  readonly shuttingDown?: boolean;
}

async function withApp<T>(
  options: Options,
  run: (url: string) => Promise<T>,
): Promise<T> {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: SERVICE,
    PORT: "3004",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...options.env,
  });
  const { logger, metrics } = createObservability(config);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: options.checks ?? buildDependencyChecks(config),
    isShuttingDown: () => options.shuttingDown ?? false,
    checkTimeoutMs: 500,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** A TCP port that accepts connections until close() is called. */
async function listeningPort(): Promise<{ port: number; close: () => void }> {
  const server = createServer();
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return {
    port: (server.address() as AddressInfo).port,
    close: () => server.close(),
  };
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const { port, close } = await listeningPort();
  close();
  return port;
}

test("GET /health returns 200 and echoes a correlation ID", async () => {
  await withApp({}, async (url) => {
    const res = await fetch(`${url}/health`, {
      headers: { "x-correlation-id": "trace-health-1" },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok", service: SERVICE });
    assert.equal(res.headers.get("x-correlation-id"), "trace-health-1");
  });
});

const POLL = { RESERVATION_EXPIRY_POLL_INTERVAL_MS: "60000" };

test("GET /ready is ok when nothing but the poll interval is configured", async () => {
  await withApp({ env: POLL }, async (url) => {
    const res = await fetch(`${url}/ready`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      status: "ok",
      service: SERVICE,
      checks: {},
    });
  });
});

test("GET /ready reports the expiry scheduler as degraded when the poll interval is unset", async () => {
  await withApp({}, async (url) => {
    const res = await fetch(`${url}/ready`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      status: "degraded",
      service: SERVICE,
      checks: { "expiry-scheduler": "down" },
    });
  });
});

test("GET /ready reports a reachable dependency as up", async () => {
  const { port, close } = await listeningPort();
  try {
    await withApp(
      {
        env: {
          ...POLL,
          RESERVATION_DATABASE_URL: `postgresql://127.0.0.1:${port}`,
        },
      },
      async (url) => {
        const res = await fetch(`${url}/ready`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as { status: string; checks: object };
        assert.equal(body.status, "ok");
        assert.deepEqual(body.checks, { database: "up" });
      },
    );
  } finally {
    close();
  }
});

test("GET /ready reflects an unreachable database (fail)", async () => {
  const port = await closedPort();
  await withApp(
    {
      env: {
        ...POLL,
        RESERVATION_DATABASE_URL: `postgresql://127.0.0.1:${port}`,
      },
    },
    async (url) => {
      const res = await fetch(`${url}/ready`);
      assert.equal(res.status, 503);
      assert.deepEqual(await res.json(), {
        status: "fail",
        service: SERVICE,
        checks: { database: "down" },
      });
    },
  );
});

test("GET /ready maps critical and optional dependency failures to fail and degraded", async () => {
  const down = async (): Promise<boolean> => false;
  const critical = { name: "critical-dep", critical: true, check: down };
  const optional = { name: "optional-dep", critical: false, check: down };
  await withApp({ checks: [critical] }, async (url) => {
    assert.equal((await fetch(`${url}/ready`)).status, 503);
  });
  await withApp({ checks: [optional] }, async (url) => {
    const res = await fetch(`${url}/ready`);
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { status: string }).status, "degraded");
  });
});

test("GET /ready fails while shutting down", async () => {
  await withApp({ shuttingDown: true }, async (url) => {
    assert.equal((await fetch(`${url}/ready`)).status, 503);
  });
});

test("GET /metrics returns Prometheus text with request metrics", async () => {
  await withApp({}, async (url) => {
    await fetch(`${url}/health`);
    const res = await fetch(`${url}/metrics`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^text\/plain/);
    const text = await res.text();
    assert.ok(text.includes(`service_info{service="${SERVICE}"} 1`));
    assert.match(text, /http_requests_total\{[^}]*route="\/health"/);
  });
});

test("GET /metrics is 404 when METRICS_ENABLED is false", async () => {
  await withApp({ env: { METRICS_ENABLED: "false" } }, async (url) => {
    assert.equal((await fetch(`${url}/metrics`)).status, 404);
  });
});

test("an unknown route returns the error envelope with the request correlation ID", async () => {
  await withApp({}, async (url) => {
    await fc.assert(
      fc.asyncProperty(fc.uuid(), async (correlationId) => {
        const res = await fetch(`${url}/no-such-route`, {
          headers: { "x-correlation-id": correlationId },
        });
        assert.equal(res.status, 404);
        const body = (await res.json()) as {
          error: { code: string; correlationId: string };
        };
        assert.deepEqual(validateErrorEnvelope(body), { valid: true });
        assert.equal(body.error.code, "NOT_FOUND");
        assert.equal(body.error.correlationId, correlationId);
        assert.equal(res.headers.get("x-correlation-id"), correlationId);
      }),
      { numRuns: 8 },
    );
  });
});

test("invalid configuration is rejected without echoing values", () => {
  assert.throws(
    () =>
      loadConfig(serviceConfigSchema, {
        SERVICE_NAME: SERVICE,
        PORT: "3004",
        RESERVATION_DATABASE_URL: "not a url with secret-value",
      }),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("RESERVATION_DATABASE_URL") &&
      !error.message.includes("secret-value"),
  );
});
