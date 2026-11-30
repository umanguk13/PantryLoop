import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import { validateErrorEnvelope } from "@pantryloop/contracts";
import { createApp } from "../src/app.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import {
  FORWARDED_RESPONSE_HEADERS,
  isErrorEnvelopeBody,
} from "../src/middleware/downstream-proxy.ts";
import { createObservability } from "../src/observability/observability.ts";

const PATH = "/api/v1/organizations/me";
const SECRET_BODY = "SECRET-DOWNSTREAM-BODY-4711";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/** Run a gateway in front of a stub downstream. Captures log lines. */
async function withGateway<T>(
  env: Record<string, string>,
  handler: Handler,
  run: (ctx: {
    url: string;
    auth: Record<string, string>;
    hits: () => number;
    logs: string[];
  }) => Promise<T>,
): Promise<T> {
  let hitCount = 0;
  const downstream = createServer((req, res) => {
    hitCount += 1;
    handler(req, res);
  });
  const origin = await listen(downstream);
  const logs: string[] = [];
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "debug",
    ORGANIZATION_SERVICE_URL: origin,
    ...env,
  });
  const logger = createLogger({
    service: "api-gateway",
    level: "debug",
    write: (line: string) => {
      logs.push(line);
    },
  });
  const { metrics } = createObservability(config);
  const authProvider = await TestAuthProvider.create();
  const userId = "00000000-0000-4000-8000-0000000000dd";
  const token = await authProvider.issueToken({ sub: userId });
  const organizationServiceClient = new StubOrganizationServiceClient();
  organizationServiceClient.setSnapshot(userId, {
    accountStatus: "ACTIVE",
    platformRoles: ["PLATFORM_ADMIN"],
    memberships: [],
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
  const gateway = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = gateway.address() as AddressInfo;
    return await run({
      url: `http://127.0.0.1:${port}`,
      auth: { authorization: `Bearer ${token}` },
      hits: () => hitCount,
      logs,
    });
  } finally {
    await close(gateway);
    await close(downstream);
  }
}

const envelopeBody = (code: string): string =>
  JSON.stringify({
    error: { code, message: "Denied.", correlationId: "downstream-1" },
  });

const sendJson =
  (status: number, body: string, headers: Record<string, string> = {}) =>
  (_req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(body);
  };

describe("no automatic retry (R53)", () => {
  for (const status of [500, 502, 503, 504]) {
    test(`a downstream ${status} is attempted exactly once`, async () => {
      await withGateway(
        {},
        sendJson(status, envelopeBody("UPSTREAM_UNAVAILABLE")),
        async ({ url, auth, hits }) => {
          const res = await fetch(`${url}${PATH}`, { headers: auth });
          assert.equal(res.status, status);
          assert.equal(hits(), 1);
        },
      );
    });
  }

  test("a dropped connection is attempted exactly once and gives 503", async () => {
    await withGateway(
      {},
      (req) => {
        req.socket.destroy();
      },
      async ({ url, auth, hits }) => {
        const res = await fetch(`${url}${PATH}`, { headers: auth });
        assert.equal(res.status, 503);
        assert.equal(hits(), 1);
      },
    );
  });
});

describe("response header allowlist (R54)", () => {
  test("copies the allowlisted headers and drops the rest", async () => {
    await withGateway(
      {},
      (_req, res) => {
        res.setHeader("Server", "downstream-secret-server");
        res.setHeader("X-Powered-By", "Express");
        res.setHeader("Set-Cookie", "sid=abc; HttpOnly");
        res.setHeader("Proxy-Authenticate", "Basic");
        res.setHeader("X-Internal-Detail", "leak");
        res.setHeader("Content-Language", "en");
        res.writeHead(200, {
          "content-type": "application/json",
          "cache-control": "private, max-age=10",
          etag: '"v1"',
          "retry-after": "7",
          "content-disposition": 'attachment; filename="a.json"',
          "x-correlation-id": "downstream-echo-1",
        });
        res.end("{}");
      },
      async ({ url, auth }) => {
        const res = await fetch(`${url}${PATH}`, { headers: auth });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("content-type"), "application/json");
        assert.equal(res.headers.get("cache-control"), "private, max-age=10");
        assert.equal(res.headers.get("etag"), '"v1"');
        assert.equal(res.headers.get("retry-after"), "7");
        assert.equal(
          res.headers.get("content-disposition"),
          'attachment; filename="a.json"',
        );
        assert.equal(res.headers.get("x-correlation-id"), "downstream-echo-1");
        for (const dropped of [
          "set-cookie",
          "server",
          "x-powered-by",
          "proxy-authenticate",
          "x-internal-detail",
          "content-language",
        ]) {
          assert.equal(res.headers.get(dropped), null, dropped);
        }
      },
    );
  });

  test("an invalid downstream correlation ID is not copied", async () => {
    await withGateway(
      {},
      (_req, res) => {
        res.writeHead(200, {
          "content-type": "application/json",
          "x-correlation-id": "bad id with spaces",
        });
        res.end("{}");
      },
      async ({ url, auth }) => {
        const res = await fetch(`${url}${PATH}`, {
          headers: { ...auth, "x-correlation-id": "gateway-id-1" },
        });
        assert.equal(res.headers.get("x-correlation-id"), "gateway-id-1");
      },
    );
  });

  test("a 429 keeps status, code, body and Retry-After", async () => {
    await withGateway(
      {},
      sendJson(429, envelopeBody("RATE_LIMITED"), { "retry-after": "12" }),
      async ({ url, auth }) => {
        const res = await fetch(`${url}${PATH}`, { headers: auth });
        assert.equal(res.status, 429);
        assert.equal(res.headers.get("retry-after"), "12");
        const body = (await res.json()) as { error: { code: string } };
        assert.equal(body.error.code, "RATE_LIMITED");
      },
    );
  });

  test("the allowlist constant names no hop-by-hop or cookie header", () => {
    for (const forbidden of ["set-cookie", "server", "x-powered-by"]) {
      assert.ok(
        !(FORWARDED_RESPONSE_HEADERS as readonly string[]).includes(forbidden),
      );
    }
  });
});

describe("invalid upstream response (R55), flag off by default", () => {
  test("the flag is off when unset", () => {
    const config = loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "api-gateway",
      PORT: "3000",
      NODE_ENV: "test",
    });
    assert.equal(config.UPSTREAM_INVALID_RESPONSE_ENABLED, false);
  });

  test("non-envelope 4xx and 5xx bodies are passed through unchanged", async () => {
    for (const status of [400, 404, 500, 503]) {
      await withGateway(
        {},
        (_req, res) => {
          res.writeHead(status, { "content-type": "text/html" });
          res.end(`<html>${SECRET_BODY}</html>`);
        },
        async ({ url, auth }) => {
          const res = await fetch(`${url}${PATH}`, { headers: auth });
          assert.equal(res.status, status);
          assert.equal(await res.text(), `<html>${SECRET_BODY}</html>`);
        },
      );
    }
  });
});

describe("invalid upstream response (R55), flag on", () => {
  const ON = { UPSTREAM_INVALID_RESPONSE_ENABLED: "true" };

  const invalidBodies: [string, string, string][] = [
    ["HTML", "text/html", `<html>${SECRET_BODY}</html>`],
    ["plain text", "text/plain", SECRET_BODY],
    ["empty", "application/json", ""],
    ["malformed JSON", "application/json", `{"error": ${SECRET_BODY}`],
    [
      "JSON that is not an envelope",
      "application/json",
      JSON.stringify({ detail: SECRET_BODY }),
    ],
    [
      "envelope with a wrong code format",
      "application/json",
      JSON.stringify({
        error: { code: "bad code", message: SECRET_BODY, correlationId: "x" },
      }),
    ],
  ];

  for (const status of [400, 404, 500, 503]) {
    for (const [label, contentType, body] of invalidBodies) {
      test(`${status} with ${label} gives 502 UPSTREAM_INVALID_RESPONSE`, async () => {
        await withGateway(
          ON,
          (_req, res) => {
            res.writeHead(status, {
              "content-type": contentType,
              "retry-after": "9",
              "set-cookie": "sid=1",
            });
            res.end(body);
          },
          async ({ url, auth, logs, hits }) => {
            const res = await fetch(`${url}${PATH}`, {
              headers: { ...auth, "x-correlation-id": "invalid-up-1" },
            });
            const text = await res.text();
            assert.equal(res.status, 502);
            assert.equal(hits(), 1);
            const parsed: unknown = JSON.parse(text);
            assert.deepEqual(validateErrorEnvelope(parsed), { valid: true });
            const error = (
              parsed as { error: { code: string; correlationId: string } }
            ).error;
            assert.equal(error.code, "UPSTREAM_INVALID_RESPONSE");
            assert.equal(error.correlationId, "invalid-up-1");
            assert.equal(res.headers.get("retry-after"), null);
            assert.equal(res.headers.get("set-cookie"), null);
            assert.ok(!text.includes(SECRET_BODY), "body was forwarded");
            assert.ok(
              !logs.join("\n").includes(SECRET_BODY),
              "body was logged",
            );
          },
        );
      });
    }
  }

  test("a valid envelope is forwarded unchanged", async () => {
    const body = envelopeBody("DONATION_NOT_RESERVABLE");
    await withGateway(ON, sendJson(409, body), async ({ url, auth }) => {
      const res = await fetch(`${url}${PATH}`, { headers: auth });
      assert.equal(res.status, 409);
      assert.equal(await res.text(), body);
    });
  });

  test("a 429 envelope keeps its Retry-After", async () => {
    await withGateway(
      ON,
      sendJson(429, envelopeBody("RATE_LIMITED"), { "retry-after": "12" }),
      async ({ url, auth }) => {
        const res = await fetch(`${url}${PATH}`, { headers: auth });
        assert.equal(res.status, 429);
        assert.equal(res.headers.get("retry-after"), "12");
      },
    );
  });

  test("a non-JSON success body (status below 400) is not checked", async () => {
    await withGateway(
      ON,
      (_req, res) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("plain ok");
      },
      async ({ url, auth }) => {
        const res = await fetch(`${url}${PATH}`, { headers: auth });
        assert.equal(res.status, 200);
        assert.equal(await res.text(), "plain ok");
      },
    );
  });

  test("a body over the validation limit is invalid", () => {
    const big = Buffer.from(
      JSON.stringify({
        error: {
          code: "X",
          message: "m",
          correlationId: "c",
          details: { pad: "a".repeat(70000) },
        },
      }),
    );
    assert.equal(isErrorEnvelopeBody(big), false);
    assert.equal(isErrorEnvelopeBody(Buffer.from(envelopeBody("X"))), true);
  });
});
