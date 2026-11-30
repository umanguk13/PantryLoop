/**
 * Amendment A1 acceptance A37, A38, A39 and A45 (task 23.6, R51, R53, R54, R55).
 * Every case runs the real createApp in front of a stub downstream. Finer cases live in
 * body-limit.test.ts and downstream-response.test.ts.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

const DEFAULT_LIMIT = 200;
const IMAGE_LIMIT = 1000;
const IMAGE_PATH = "/api/v1/donations/d-1/images"; // class upload-image
const DEFAULT_PATH = "/api/v1/donations/d-1/notes"; // class default
const READ_PATH = "/api/v1/organizations/me";
const SECRET_BODY = "SECRET-A45-BODY-8812";

type Handler = (
  req: IncomingMessage,
  res: ServerResponse,
  received: Buffer,
) => void;

interface Ctx {
  url: string;
  auth: Record<string, string>;
  hits: () => number;
  lastBody: () => Buffer;
}

async function withGateway(
  env: Record<string, string>,
  handler: Handler,
  run: (ctx: Ctx) => Promise<void>,
): Promise<void> {
  let hitCount = 0;
  let lastBody = Buffer.alloc(0);
  const downstream = createServer((req, res) => {
    hitCount += 1;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("error", () => undefined);
    req.on("end", () => {
      lastBody = Buffer.concat(chunks);
      handler(req, res, lastBody);
    });
  });
  await new Promise<void>((r) => downstream.listen(0, "127.0.0.1", () => r()));
  const origin = `http://127.0.0.1:${(downstream.address() as AddressInfo).port}`;
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ORGANIZATION_SERVICE_URL: origin,
    DONATION_SERVICE_URL: origin,
    BODY_LIMIT_DEFAULT_BYTES: String(DEFAULT_LIMIT),
    BODY_LIMIT_UPLOAD_IMAGE_BYTES: String(IMAGE_LIMIT),
    ...env,
  });
  const logger = createLogger({
    service: "api-gateway",
    level: "silent",
    write: () => undefined,
  });
  const { metrics } = createObservability(config);
  const authProvider = await TestAuthProvider.create();
  const userId = "00000000-0000-4000-8000-0000000000ee";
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
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    await run({
      url: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`,
      auth: { authorization: `Bearer ${token}` },
      hits: () => hitCount,
      lastBody: () => lastBody,
    });
  } finally {
    for (const s of [gateway, downstream]) {
      s.closeAllConnections();
      await new Promise<void>((r) => s.close(() => r()));
    }
  }
}

const BOUNDARY = "----a1boundary";

/** A multipart body of exactly `size` bytes with deterministic, non-text content. */
function multipartOfSize(size: number): { body: Buffer; type: string } {
  const head = Buffer.from(
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="a.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${BOUNDARY}--\r\n`);
  const fill = size - head.length - tail.length;
  assert.ok(fill > 0, "size too small for the multipart envelope");
  const payload = Buffer.alloc(fill);
  for (let i = 0; i < fill; i += 1) payload[i] = (i * 31 + 7) & 0xff;
  const body = Buffer.concat([head, payload, tail]);
  assert.equal(body.length, size);
  return { body, type: `multipart/form-data; boundary=${BOUNDARY}` };
}

const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

const postMultipart = (
  ctx: Ctx,
  path: string,
  size: number,
): Promise<Response> => {
  const { body, type } = multipartOfSize(size);
  return fetch(`${ctx.url}${path}`, {
    method: "POST",
    body,
    headers: { ...ctx.auth, "content-type": type },
  });
};

const jsonOk: Handler = (_req, res, received) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ received: received.length }));
};

const envelope = (code: string): string =>
  JSON.stringify({
    error: { code, message: "Denied.", correlationId: "downstream-1" },
  });

describe("A37: body limit per class", () => {
  test("a multipart body one byte over the override limit gets 413 PAYLOAD_TOO_LARGE and no downstream call", async () => {
    await withGateway({}, jsonOk, async (ctx) => {
      const res = await postMultipart(ctx, IMAGE_PATH, IMAGE_LIMIT + 1);
      assert.equal(res.status, 413);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, "PAYLOAD_TOO_LARGE");
      assert.equal(ctx.hits(), 0);
    });
  });

  test("a body above the default limit and at the override limit reaches the downstream byte for byte", async () => {
    await withGateway({}, jsonOk, async (ctx) => {
      const sent = multipartOfSize(IMAGE_LIMIT);
      assert.ok(sent.body.length > DEFAULT_LIMIT);
      const res = await postMultipart(ctx, IMAGE_PATH, IMAGE_LIMIT);
      assert.equal(res.status, 200);
      assert.equal(ctx.hits(), 1);
      assert.equal(sha(ctx.lastBody()), sha(sent.body));
    });
  });

  test("the same multipart body sent to a default-class route is never forwarded (415, JSON only)", async () => {
    await withGateway({}, jsonOk, async (ctx) => {
      const res = await postMultipart(ctx, DEFAULT_PATH, IMAGE_LIMIT + 1);
      assert.equal(res.status, 415);
      assert.equal(ctx.hits(), 0);
    });
  });

  test("a default-class JSON body one byte over the R24 limit gets 413 PAYLOAD_TOO_LARGE, and a body at the limit passes", async () => {
    await withGateway({}, jsonOk, async (ctx) => {
      const jsonOfSize = (size: number): string =>
        JSON.stringify({ a: "x".repeat(size - '{"a":""}'.length) });
      const send = (size: number): Promise<Response> =>
        fetch(`${ctx.url}${DEFAULT_PATH}`, {
          method: "POST",
          headers: { ...ctx.auth, "content-type": "application/json" },
          body: jsonOfSize(size),
        });
      const over = await send(DEFAULT_LIMIT + 1);
      assert.equal(over.status, 413);
      const body = (await over.json()) as { error: { code: string } };
      assert.equal(body.error.code, "PAYLOAD_TOO_LARGE");
      assert.equal(ctx.hits(), 0);
      assert.equal((await send(DEFAULT_LIMIT)).status, 200);
    });
  });
});
describe("A38: 429 passes through", () => {
  test("status, code and Retry-After reach the client unchanged", async () => {
    await withGateway(
      {},
      (_req, res) => {
        res.writeHead(429, {
          "content-type": "application/json",
          "retry-after": "37",
        });
        res.end(envelope("RATE_LIMITED"));
      },
      async (ctx) => {
        const res = await fetch(`${ctx.url}${READ_PATH}`, {
          headers: ctx.auth,
        });
        assert.equal(res.status, 429);
        assert.equal(res.headers.get("retry-after"), "37");
        const body = (await res.json()) as { error: { code: string } };
        assert.equal(body.error.code, "RATE_LIMITED");
        assert.equal(ctx.hits(), 1);
      },
    );
  });
});

describe("A39: no second attempt", () => {
  test("a downstream failure on the first attempt is not retried", async () => {
    await withGateway(
      {},
      (_req, res) => {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(envelope("UPSTREAM_UNAVAILABLE"));
      },
      async (ctx) => {
        const res = await fetch(`${ctx.url}${READ_PATH}`, {
          headers: ctx.auth,
        });
        assert.equal(res.status, 503);
        assert.equal(ctx.hits(), 1);
      },
    );
  });

  test("a POST that fails on a dropped connection is not retried", async () => {
    await withGateway(
      {},
      (req) => {
        req.socket.destroy();
      },
      async (ctx) => {
        const res = await fetch(`${ctx.url}${DEFAULT_PATH}`, {
          method: "POST",
          headers: { ...ctx.auth, "content-type": "application/json" },
          body: JSON.stringify({ a: 1 }),
        });
        assert.equal(res.status, 503);
        assert.equal(ctx.hits(), 1);
      },
    );
  });
});

describe("A45: non-JSON 500 body with the flag on", () => {
  test("gives 502 UPSTREAM_INVALID_RESPONSE and does not forward the body", async () => {
    await withGateway(
      { UPSTREAM_INVALID_RESPONSE_ENABLED: "true" },
      (_req, res) => {
        res.writeHead(500, { "content-type": "text/html" });
        res.end(`<html>${SECRET_BODY}</html>`);
      },
      async (ctx) => {
        const res = await fetch(`${ctx.url}${READ_PATH}`, {
          headers: ctx.auth,
        });
        const text = await res.text();
        assert.equal(res.status, 502);
        assert.equal(
          (JSON.parse(text) as { error: { code: string } }).error.code,
          "UPSTREAM_INVALID_RESPONSE",
        );
        assert.ok(!text.includes(SECRET_BODY));
        assert.equal(ctx.hits(), 1);
      },
    );
  });
});
