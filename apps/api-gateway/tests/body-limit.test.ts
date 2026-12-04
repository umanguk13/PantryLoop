import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { ROUTE_ENTRY_LOCALS_KEY } from "../src/authorization/route-registry.ts";
import type {
  BodyClass,
  RouteEntry,
} from "../src/authorization/route-registry.ts";
import { bodyLimit, resolveBodyLimits } from "../src/middleware/body-limit.ts";
import { createDownstreamProxy } from "../src/middleware/downstream-proxy.ts";

const LIMIT = 1000;
const limits = resolveBodyLimits(
  {
    BODY_LIMIT_UPLOAD_IMAGE_BYTES: LIMIT,
    BODY_LIMIT_UPLOAD_EVIDENCE_BYTES: 50,
  },
  200,
);

describe("resolveBodyLimits (R51)", () => {
  test("an unset override uses the default limit", () => {
    assert.equal(limits["upload-document"], 200);
    assert.equal(limits["upload-image"], LIMIT);
    assert.equal(limits["upload-evidence"], 50);
  });
});

let upstream: http.Server;
let gateway: http.Server;
let upstreamBytes = 0;
let upstreamHits = 0;
let upstreamContentType: string | undefined;
let gatewayUrl = "";

before(async () => {
  upstream = http.createServer((req, res) => {
    upstreamHits += 1;
    upstreamContentType = req.headers["content-type"];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
    });
    req.on("end", () => {
      upstreamBytes = total;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ received: total }));
    });
    req.on("error", () => {
      /* the gateway aborted the upload */
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

  const app = express();
  app.use(correlationIdMiddleware());
  // Stands in for authz: record the entry the route resolved to.
  app.use((req, res, next) => {
    const bodyClass = req.path.slice("/api/v1/up/".length) as BodyClass;
    res.locals[ROUTE_ENTRY_LOCALS_KEY] = { bodyClass } as RouteEntry;
    next();
  });
  app.use(bodyLimit(limits));
  const route = {
    prefix: "/api/v1/up",
    service: "organization-service",
    baseUrl: upstreamUrl,
  };
  app.use(
    createDownstreamProxy({
      routes: [route],
      routeFor: () => route,
      logger: createLogger({
        service: "api-gateway",
        level: "silent",
        write: () => undefined,
      }),
      timeoutMs: 5000,
    }),
  );
  app.use(
    errorHandler(
      createLogger({
        service: "api-gateway",
        level: "silent",
        write: () => undefined,
      }),
    ),
  );
  gateway = http.createServer(app);
  await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", r));
  gatewayUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
});

after(() => {
  gateway.closeAllConnections();
  upstream.closeAllConnections();
  gateway.close();
  upstream.close();
});

const post = (
  path: string,
  body: Buffer,
  headers: Record<string, string> = {},
) =>
  fetch(`${gatewayUrl}/api/v1/up${path}`, {
    method: "POST",
    body,
    headers: { "content-type": "application/octet-stream", ...headers },
  });

describe("bodyLimit streaming (R51)", () => {
  test("a body at the limit is forwarded unmodified", async () => {
    upstreamHits = 0;
    const res = await post("/upload-image", Buffer.alloc(LIMIT, 1));
    assert.equal(res.status, 200);
    assert.equal(upstreamBytes, LIMIT);
    assert.equal(upstreamContentType, "application/octet-stream");
  });

  test("a declared Content-Length over the limit is rejected before any upstream call", async () => {
    upstreamHits = 0;
    const res = await post("/upload-image", Buffer.alloc(LIMIT + 1, 1));
    assert.equal(res.status, 413);
    const body = (await res.json()) as { error?: { code?: string } };
    assert.equal(JSON.stringify(body).includes("PAYLOAD_TOO_LARGE"), true);
    assert.equal(upstreamHits, 0);
  });

  test("a chunked body that crosses the limit while streaming gets 413", async () => {
    const chunk = Buffer.alloc(400, 1);
    let sent = 0;
    upstreamHits = 0;
    // No Content-Length (chunked), 4000 bytes in total, so only the streamed count can catch it.
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 10) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const res = await fetch(`${gatewayUrl}/api/v1/up/upload-image`, {
      method: "POST",
      body: stream,
      duplex: "half",
      headers: { "content-type": "application/octet-stream" },
    } as RequestInit).catch((error: unknown) => error);
    // The server may close the connection once it answers, so a reset is also a rejection.
    if (res instanceof Response) {
      assert.equal(res.status, 413);
    } else {
      assert.ok(res instanceof Error);
    }
  });

  test("each class uses its own limit", async () => {
    assert.equal(
      (await post("/upload-evidence", Buffer.alloc(50))).status,
      200,
    );
    assert.equal(
      (await post("/upload-evidence", Buffer.alloc(51))).status,
      413,
    );
    // upload-document is unset, so the 200 byte default applies.
    assert.equal(
      (await post("/upload-document", Buffer.alloc(200))).status,
      200,
    );
    assert.equal(
      (await post("/upload-document", Buffer.alloc(201))).status,
      413,
    );
  });

  test("the default class is not touched (express.json owns it)", async () => {
    const seen: string[] = [];
    const app = express();
    app.use((_req, res, next) => {
      res.locals[ROUTE_ENTRY_LOCALS_KEY] = {
        bodyClass: "default",
      } as RouteEntry;
      next();
    });
    app.use(bodyLimit(limits));
    app.post("/x", (req, res) => {
      seen.push(String(res.locals["limitedBody"]));
      req.resume();
      res.json({});
    });
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`;
    const res = await fetch(url, { method: "POST", body: Buffer.alloc(5000) });
    assert.equal(res.status, 200);
    assert.deepEqual(seen, ["undefined"]);
    server.closeAllConnections();
    server.close();
  });
});
