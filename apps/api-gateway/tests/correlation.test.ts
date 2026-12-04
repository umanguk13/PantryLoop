import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import type { Server } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import { validateErrorEnvelope } from "@pantryloop/contracts";
import { createApp } from "../src/app.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

/**
 * A3: a request through the gateway carries one correlation ID into downstream service logs.
 * The gateway runs in this process. The downstream is the real organization-service started as a
 * child process (not imported, so the cross-service boundary rule holds) and its stdout JSON log
 * lines are captured.
 */

const ORGANIZATION_DIR = fileURLToPath(
  new URL("../../services/organization-service/", import.meta.url),
);
const PING = "/api/v1/organizations/ping";

type LogLine = Record<string, unknown>;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

interface Downstream {
  readonly url: string;
  readonly lines: LogLine[];
  readonly raw: string[];
  readonly child: ChildProcess;
}

async function startOrganizationService(): Promise<Downstream> {
  const port = await freePort();
  const child = spawn(process.execPath, ["src/server.ts"], {
    cwd: ORGANIZATION_DIR,
    env: {
      ...process.env,
      SERVICE_NAME: "organization-service",
      PORT: String(port),
      NODE_ENV: "test",
      LOG_LEVEL: "info",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines: LogLine[] = [];
  const raw: string[] = [];
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const ready = new Promise<void>((resolve, reject) => {
    child.once("exit", (code) =>
      reject(new Error(`organization-service exited (${code}): ${stderr}`)),
    );
    if (child.stdout === null) {
      reject(new Error("no stdout"));
      return;
    }
    createInterface({ input: child.stdout }).on("line", (line) => {
      raw.push(line);
      const parsed = JSON.parse(line) as LogLine;
      lines.push(parsed);
      if (parsed["msg"] === "Service listening") resolve();
    });
  });
  await ready;
  return { url: `http://127.0.0.1:${port}`, lines, raw, child };
}

async function withGateway<T>(
  env: Record<string, string>,
  run: (
    url: string,
    gatewayRaw: string[],
    auth: Record<string, string>,
  ) => Promise<T>,
): Promise<T> {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...env,
  });
  const gatewayRaw: string[] = [];
  const logger = createLogger({
    service: "api-gateway",
    level: "debug",
    write: (line) => gatewayRaw.push(line),
  });
  const { metrics } = createObservability(config);
  // Real token verification and authorization run; only the key source and the
  // membership source are in-process doubles.
  const authProvider = await TestAuthProvider.create();
  const userId = "00000000-0000-4000-8000-0000000000aa";
  const token = await authProvider.issueToken({ sub: userId });
  const organizationServiceClient = new StubOrganizationServiceClient();
  organizationServiceClient.setSnapshot(userId, {
    accountStatus: "ACTIVE",
    platformRoles: [],
    memberships: [
      {
        organizationId: "org-1",
        organizationType: "DONOR",
        role: "DONOR_ADMIN",
        organizationStatus: "VERIFIED",
      },
    ],
  });
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    authProvider,
    organizationServiceClient,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${port}`, gatewayRaw, {
      authorization: `Bearer ${token}`,
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("gateway correlation ID propagation over HTTP", () => {
  let downstream: Downstream;

  before(async () => {
    downstream = await startOrganizationService();
  });

  after(async () => {
    const exited = new Promise<void>((resolve) =>
      downstream.child.once("exit", () => resolve()),
    );
    downstream.child.kill();
    await exited;
  });

  const pingLines = (): LogLine[] =>
    downstream.lines.filter((line) => line["msg"] === "Ping handled");

  test("a client-supplied ID reaches the downstream logs and the response", async () => {
    await withGateway(
      { ORGANIZATION_SERVICE_URL: downstream.url },
      async (url, gatewayRaw, auth) => {
        const before = pingLines().length;
        const res = await fetch(`${url}${PING}`, {
          headers: { ...auth, "x-correlation-id": "client-corr-1" },
        });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), {
          status: "ok",
          service: "organization-service",
        });
        assert.equal(res.headers.get("x-correlation-id"), "client-corr-1");
        const lines = pingLines().slice(before);
        assert.equal(lines.length, 1);
        assert.equal(lines[0]?.["correlationId"], "client-corr-1");
        assert.equal(lines[0]?.["service"], "organization-service");
        assert.ok(
          gatewayRaw.some(
            (l) =>
              l.includes('"msg":"Request forwarded"') &&
              l.includes('"correlationId":"client-corr-1"'),
          ),
        );
      },
    );
  });

  test("an ID generated at the gateway reaches the downstream logs and the response", async () => {
    await withGateway(
      { ORGANIZATION_SERVICE_URL: downstream.url },
      async (url, _raw, auth) => {
        const before = pingLines().length;
        const res = await fetch(`${url}${PING}`, { headers: auth });
        assert.equal(res.status, 200);
        const id = res.headers.get("x-correlation-id");
        assert.match(id ?? "", /^[0-9a-f-]{36}$/);
        const lines = pingLines().slice(before);
        assert.equal(lines.length, 1);
        assert.equal(lines[0]?.["correlationId"], id);
      },
    );
  });

  test("an unsafe client ID is replaced and the replacement is propagated", async () => {
    await withGateway(
      { ORGANIZATION_SERVICE_URL: downstream.url },
      async (url, _raw, auth) => {
        const before = pingLines().length;
        const res = await fetch(`${url}${PING}`, {
          headers: { ...auth, "x-correlation-id": "bad id with spaces" },
        });
        const id = res.headers.get("x-correlation-id");
        assert.notEqual(id, "bad id with spaces");
        assert.equal(pingLines().slice(before)[0]?.["correlationId"], id);
      },
    );
  });

  test("the Authorization header is forwarded but never logged", async () => {
    await withGateway(
      { ORGANIZATION_SERVICE_URL: downstream.url },
      async (url, gatewayRaw, auth) => {
        const secret = (auth["authorization"] ?? "").replace("Bearer ", "");
        assert.ok(secret.length > 20);
        const res = await fetch(`${url}${PING}`, {
          headers: auth,
        });
        assert.equal(res.status, 200);
        assert.ok(!gatewayRaw.join("\n").includes(secret));
        assert.ok(!downstream.raw.join("\n").includes(secret));
      },
    );
  });

  test("internal paths are never forwarded", async () => {
    await withGateway(
      { ORGANIZATION_SERVICE_URL: downstream.url },
      async (url, _raw, auth) => {
        const before = downstream.raw.length;
        const paths = [
          "/internal/v1/ping",
          "/api/v1/organizations/internal/v1/ping",
          "/api/v1/organizations/%2e%2e/%2e%2e/internal/v1/ping",
          "/api/v1/organizations/../../internal/v1/ping",
          "/api/v1/organizations/..%2finternal/v1/ping",
        ];
        for (const path of paths) {
          const res = await fetch(`${url}${path}`, {
            headers: { ...auth, "x-correlation-id": "internal-probe" },
          });
          assert.equal(res.status, 404, path);
          const body: unknown = await res.json();
          assert.deepEqual(validateErrorEnvelope(body), { valid: true }, path);
        }
        assert.equal(
          downstream.raw.length,
          before,
          "downstream received a request",
        );
      },
    );
  });

  test("methods outside the allowed set get the error envelope", async () => {
    await withGateway(
      { ORGANIZATION_SERVICE_URL: downstream.url },
      async (url, _raw, auth) => {
        const res = await fetch(`${url}${PING}`, {
          headers: auth,
          method: "PROPFIND",
        });
        assert.equal(res.status, 405);
        const body = (await res.json()) as { error: { code: string } };
        assert.deepEqual(validateErrorEnvelope(body), { valid: true });
        assert.equal(body.error.code, "METHOD_NOT_ALLOWED");
      },
    );
  });
});

describe("correlation ID on the extended route table (A13, A15, R26)", () => {
  const PATHS: [string, string][] = [
    ["DONATION_SERVICE_URL", "/api/v1/donations/abc"],
    ["RESERVATION_SERVICE_URL", "/api/v1/reservations/abc"],
    ["IMPACT_SERVICE_URL", "/api/v1/impact/abc"],
  ];

  test("the ID is forwarded to each service, echoed on the response, and kept on POST", async () => {
    const received: { path: string; id: string | undefined }[] = [];
    const stub: Server = createHttpServer((req, res) => {
      const header = req.headers["x-correlation-id"];
      received.push({
        path: req.url ?? "",
        id: typeof header === "string" ? header : undefined,
      });
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) =>
      stub.listen(0, "127.0.0.1", () => resolve()),
    );
    const origin = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
    try {
      const env: Record<string, string> = {};
      for (const [variable] of PATHS) env[variable] = origin;
      await withGateway(env, async (url, _raw, auth) => {
        for (const [, path] of PATHS) {
          for (const method of ["GET", "POST"]) {
            const id = `corr-${method}-${path.split("/")[3] ?? ""}`;
            const res = await fetch(`${url}${path}`, {
              method,
              headers: {
                ...auth,
                "x-correlation-id": id,
                "content-type": "application/json",
              },
              ...(method === "POST" ? { body: "{}" } : {}),
            });
            assert.equal(res.status, 200, `${method} ${path}`);
            assert.equal(res.headers.get("x-correlation-id"), id);
            assert.equal(received.at(-1)?.path, path);
            assert.equal(received.at(-1)?.id, id);
          }
          // No client ID: one generated ID is forwarded and echoed.
          const res = await fetch(`${url}${path}`, { headers: auth });
          const generated = res.headers.get("x-correlation-id");
          assert.match(generated ?? "", /^[0-9a-f-]{36}$/);
          assert.equal(received.at(-1)?.id, generated);
        }
      });
    } finally {
      stub.closeAllConnections();
      await new Promise<void>((resolve) => stub.close(() => resolve()));
    }
  });

  test("a spoofed trusted header does not alter the forwarded correlation ID", async () => {
    let seenId: string | undefined;
    const stub: Server = createHttpServer((req, res) => {
      const header = req.headers["x-correlation-id"];
      seenId = typeof header === "string" ? header : undefined;
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((resolve) =>
      stub.listen(0, "127.0.0.1", () => resolve()),
    );
    const origin = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
    try {
      await withGateway(
        { DONATION_SERVICE_URL: origin },
        async (url, _raw, auth) => {
          const res = await fetch(`${url}/api/v1/donations/abc`, {
            headers: {
              ...auth,
              "x-correlation-id": "real-id",
              "x-user-id": "attacker",
            },
          });
          assert.equal(res.status, 200);
          assert.equal(seenId, "real-id");
          assert.equal(res.headers.get("x-correlation-id"), "real-id");
        },
      );
    } finally {
      stub.closeAllConnections();
      await new Promise<void>((resolve) => stub.close(() => resolve()));
    }
  });
});

describe("downstream failure returns the safe error envelope", () => {
  async function expectEnvelope(
    res: Response,
    status: number,
    code: string,
    correlationId: string,
  ): Promise<void> {
    assert.equal(res.status, status);
    const text = await res.text();
    const body: unknown = JSON.parse(text);
    assert.deepEqual(validateErrorEnvelope(body), { valid: true });
    const error = (body as { error: { code: string; correlationId: string } })
      .error;
    assert.equal(error.code, code);
    assert.equal(error.correlationId, correlationId);
    assert.equal(res.headers.get("x-correlation-id"), correlationId);
    for (const leak of ["ECONNREFUSED", "127.0.0.1", "fetch failed", "stack"]) {
      assert.ok(!text.includes(leak), `leaked ${leak}`);
    }
  }

  test("an unreachable downstream gives 503 UPSTREAM_UNAVAILABLE", async () => {
    const port = await freePort();
    await withGateway(
      { ORGANIZATION_SERVICE_URL: `http://127.0.0.1:${port}` },
      async (url, _raw, auth) => {
        const res = await fetch(`${url}${PING}`, {
          headers: { ...auth, "x-correlation-id": "outage-1" },
        });
        await expectEnvelope(res, 503, "UPSTREAM_UNAVAILABLE", "outage-1");
      },
    );
  });

  test("a missing downstream URL gives 503 UPSTREAM_UNAVAILABLE", async () => {
    await withGateway({}, async (url, _raw, auth) => {
      const res = await fetch(`${url}${PING}`, {
        headers: { ...auth, "x-correlation-id": "outage-2" },
      });
      await expectEnvelope(res, 503, "UPSTREAM_UNAVAILABLE", "outage-2");
    });
  });

  test("a downstream that never answers gives 504 UPSTREAM_TIMEOUT", async () => {
    const hung = createHttpServer(() => undefined);
    await new Promise<void>((resolve) =>
      hung.listen(0, "127.0.0.1", () => resolve()),
    );
    try {
      const { port } = hung.address() as AddressInfo;
      await withGateway(
        {
          ORGANIZATION_SERVICE_URL: `http://127.0.0.1:${port}`,
          UPSTREAM_TIMEOUT_MS: "200",
        },
        async (url, _raw, auth) => {
          const res = await fetch(`${url}${PING}`, {
            headers: { ...auth, "x-correlation-id": "outage-3" },
          });
          await expectEnvelope(res, 504, "UPSTREAM_TIMEOUT", "outage-3");
        },
      );
    } finally {
      hung.closeAllConnections();
      await new Promise<void>((resolve) => hung.close(() => resolve()));
    }
  });
});
