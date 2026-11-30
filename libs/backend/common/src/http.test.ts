import assert from "node:assert/strict";
import { test } from "node:test";
import { validateErrorEnvelope } from "@pantryloop/contracts";
import express from "express";
import { z } from "zod";
import {
  amqpCorrelationHeaders,
  AppError,
  correlationIdMiddleware,
  createHealthRouter,
  createMetricsRegistry,
  createMetricsRouter,
  errorHandler,
  extractAmqpCorrelationId,
  forbidden,
  getCorrelationId,
  InMemoryServiceIdentityVerifier,
  metricsMiddleware,
  notFoundHandler,
  requireServiceIdentity,
  ROUTE_TEMPLATE_LOCALS_KEY,
} from "./index.ts";
import type { DependencyCheck } from "./index.ts";
import { capturingLogger, closeServer, listen } from "./test-helpers.ts";

function buildApp(checks: DependencyCheck[] = [], shuttingDown = false) {
  const { logger, raw } = capturingLogger();
  const registry = createMetricsRegistry("test-service");
  const verifier = new InMemoryServiceIdentityVerifier(() => 1_000);
  verifier.issue("good", {
    caller: "reservation-service",
    audience: "donation-service",
    scopes: ["donation:read"],
    expiresAt: 5_000,
  });
  verifier.issue("old", {
    caller: "reservation-service",
    audience: "donation-service",
    scopes: ["donation:read"],
    expiresAt: 500,
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(metricsMiddleware(registry));
  app.use(
    createHealthRouter({
      serviceName: "test-service",
      checks,
      checkTimeoutMs: 100,
      isShuttingDown: () => shuttingDown,
    }),
  );
  app.use(createMetricsRouter(registry));
  app.get("/ctx", (_req, res) => {
    logger.info("inside handler");
    res.json({ id: getCorrelationId() });
  });
  app.get("/boom", () => {
    throw new Error("db password=hunter2 at C:\\secret\\file.ts");
  });
  app.get("/app-error", () => {
    throw forbidden();
  });
  app.get("/custom", () => {
    throw new AppError(409, "RESERVATION_CONFLICT", "Already reserved.");
  });
  app.get("/zod", (req) => {
    z.object({ qty: z.number().positive() }).parse({ qty: req.query["qty"] });
  });
  app.get(
    "/internal/v1/ping",
    requireServiceIdentity(verifier, {
      audience: "donation-service",
      scopes: ["donation:read"],
    }),
    (_req, res) => {
      res.json({ ok: true });
    },
  );
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return { app, raw };
}

async function withApp<T>(
  app: express.Express,
  fn: (url: string) => Promise<T>,
): Promise<T> {
  const { server, url } = await listen(app);
  try {
    return await fn(url);
  } finally {
    await closeServer(server);
  }
}

test("correlation id: generated and returned when missing, echoed when valid, replaced when unsafe", async () => {
  const { app, raw } = buildApp();
  await withApp(app, async (url) => {
    const generated = await fetch(`${url}/ctx`);
    const id = generated.headers.get("x-correlation-id");
    assert.match(id ?? "", /^[0-9a-f-]{36}$/);
    assert.deepEqual(await generated.json(), { id });

    const echoed = await fetch(`${url}/ctx`, {
      headers: { "x-correlation-id": "client-id-1" },
    });
    assert.equal(echoed.headers.get("x-correlation-id"), "client-id-1");
    assert.ok(raw.some((l) => l.includes('"correlationId":"client-id-1"')));

    const unsafe = await fetch(`${url}/ctx`, {
      headers: { "x-correlation-id": "bad id\twith space" },
    });
    assert.notEqual(
      unsafe.headers.get("x-correlation-id"),
      "bad id\twith space",
    );
  });
});

test("AMQP correlation header: read, generate when missing, publish from context", () => {
  assert.deepEqual(extractAmqpCorrelationId({ correlationId: "amqp-1" }), {
    correlationId: "amqp-1",
    generated: false,
  });
  assert.deepEqual(
    extractAmqpCorrelationId({ correlationId: Buffer.from("amqp-2") }),
    { correlationId: "amqp-2", generated: false },
  );
  assert.equal(extractAmqpCorrelationId(undefined).generated, true);
  assert.equal(
    extractAmqpCorrelationId({ correlationId: "bad id" }).generated,
    true,
  );
  assert.deepEqual(amqpCorrelationHeaders("pub-1"), { correlationId: "pub-1" });
});

test("error envelope: contracts-valid, stable codes, no stack or internal text", async () => {
  const { app, raw } = buildApp();
  await withApp(app, async (url) => {
    const cases: [string, number, string][] = [
      ["/boom", 500, "INTERNAL_ERROR"],
      ["/app-error", 403, "FORBIDDEN"],
      ["/custom", 409, "RESERVATION_CONFLICT"],
      ["/zod?qty=-3", 400, "VALIDATION_FAILED"],
      ["/missing", 404, "NOT_FOUND"],
    ];
    for (const [path, status, code] of cases) {
      const res = await fetch(`${url}${path}`, {
        headers: { "x-correlation-id": "cid-9" },
      });
      const body: unknown = await res.json();
      const text = JSON.stringify(body);
      assert.equal(res.status, status, path);
      assert.deepEqual(validateErrorEnvelope(body), { valid: true }, path);
      assert.equal((body as { error: { code: string } }).error.code, code);
      assert.equal(
        (body as { error: { correlationId: string } }).error.correlationId,
        "cid-9",
      );
      for (const leak of ["hunter2", "secret", ".ts", "at ", "stack"]) {
        assert.ok(!text.includes(leak), `${path} leaked ${leak}`);
      }
    }
    // Fixed correlation id: a generated UUID could contain "-3" by chance.
    const zod = await (
      await fetch(`${url}/zod?qty=-3`, {
        headers: { "x-correlation-id": "cid-9" },
      })
    ).text();
    assert.ok(!zod.includes("-3"), "submitted value echoed");
  });
  assert.ok(!raw.join("").includes("hunter2"));
});

test("ready: ok, degraded for non-critical down, fail for critical down or timeout", async () => {
  const up = (name: string, critical: boolean): DependencyCheck => ({
    name,
    critical,
    check: () => Promise.resolve(true),
  });
  const down = (name: string, critical: boolean): DependencyCheck => ({
    name,
    critical,
    check: () => Promise.reject(new Error("connect ECONNREFUSED 10.0.0.5")),
  });
  const hang: DependencyCheck = {
    name: "postgres",
    critical: true,
    check: () => new Promise<boolean>(() => undefined),
  };

  const scenarios: [DependencyCheck[], number, string][] = [
    [[up("postgres", true), up("rabbitmq", false)], 200, "ok"],
    [[up("postgres", true), down("rabbitmq", false)], 200, "degraded"],
    [[down("postgres", true), up("rabbitmq", false)], 503, "fail"],
    [[hang], 503, "fail"],
  ];
  for (const [checks, status, expected] of scenarios) {
    const { app } = buildApp(checks);
    await withApp(app, async (url) => {
      const res = await fetch(`${url}/ready`);
      const text = await res.text();
      assert.equal(res.status, status);
      assert.equal((JSON.parse(text) as { status: string }).status, expected);
      assert.ok(!text.includes("ECONNREFUSED"));
      assert.equal(res.headers.get("cache-control"), "no-store");
    });
  }
});

test("health stays 200 and ready fails while shutting down", async () => {
  const { app } = buildApp([], true);
  await withApp(app, async (url) => {
    assert.equal((await fetch(`${url}/health`)).status, 200);
    assert.equal((await fetch(`${url}/ready`)).status, 503);
  });
});

test("metrics: Prometheus text with bounded route labels", async () => {
  const { app } = buildApp();
  await withApp(app, async (url) => {
    await fetch(`${url}/health`);
    await fetch(`${url}/no/such/path/with-id-123`);
    const res = await fetch(`${url}/metrics`);
    const text = await res.text();
    assert.match(
      res.headers.get("content-type") ?? "",
      /^text\/plain; version=0\.0\.4/,
    );
    assert.match(text, /# TYPE http_requests_total counter/);
    assert.match(
      text,
      /http_requests_total\{method="GET",route="\/health",status="200"\} 1/,
    );
    assert.match(text, /route="unmatched",status="404"/);
    assert.match(
      text,
      /http_request_duration_seconds_bucket\{.*le="\+Inf"\} 1/,
    );
    assert.match(text, /service_info\{service="test-service"\} 1/);
    assert.ok(!text.includes("with-id-123"));
  });
});

test("metrics endpoint can be disabled", async () => {
  const app = express();
  app.use(createMetricsRouter(createMetricsRegistry("s"), { enabled: false }));
  await withApp(app, async (url) => {
    assert.equal((await fetch(`${url}/metrics`)).status, 404);
  });
});

test("service identity: valid token passes, others are rejected with safe errors", async () => {
  const { app } = buildApp();
  await withApp(app, async (url) => {
    const call = (token?: string) =>
      fetch(`${url}/internal/v1/ping`, {
        headers:
          token === undefined ? {} : { authorization: `Bearer ${token}` },
      });
    assert.equal((await call("good")).status, 200);
    assert.equal((await call()).status, 401);
    assert.equal((await call("nope")).status, 401);
    assert.equal((await call("old")).status, 401);
  });
});

test("service identity verifier double checks audience and scope", async () => {
  const verifier = new InMemoryServiceIdentityVerifier(() => 0);
  verifier.issue("t", {
    caller: "a",
    audience: "b",
    scopes: ["x"],
    expiresAt: 10,
  });
  await assert.rejects(verifier.verify("t", { audience: "c" }), {
    reason: "wrong-audience",
  });
  await assert.rejects(verifier.verify("t", { audience: "b", scopes: ["y"] }), {
    reason: "missing-scope",
  });
  assert.equal(
    (await verifier.verify("t", { audience: "b", scopes: ["x"] })).caller,
    "a",
  );
  verifier.revoke("t");
  await assert.rejects(verifier.verify("t", { audience: "b" }), {
    reason: "unknown",
  });
});

test("errorHandler logs the route template from res.locals when set, else the request path", async () => {
  const { logger, raw } = capturingLogger();
  const app = express();
  app.use(correlationIdMiddleware());
  app.get("/with-template/:id", (_req, res, next) => {
    res.locals[ROUTE_TEMPLATE_LOCALS_KEY] = "/with-template/{id}";
    next(forbidden());
  });
  app.get("/plain/:id", (_req, _res, next) => {
    next(forbidden());
  });
  app.use(errorHandler(logger));
  await withApp(app, async (url) => {
    await fetch(`${url}/with-template/SECRET-ID-1?x=1`);
    await fetch(`${url}/plain/ID-2`);
  });
  const lines = raw.map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(lines[0]?.["path"], "/with-template/{id}");
  assert.ok(!raw[0]?.includes("SECRET-ID-1"));
  assert.equal(lines[1]?.["path"], "/plain/ID-2");
});
