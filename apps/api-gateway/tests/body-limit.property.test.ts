/**
 * Property 25: Body size boundary holds per class.
 * For each upload class, a body is accepted iff its size <= the class limit, otherwise the
 * gateway answers 413 PAYLOAD_TOO_LARGE. Holds for a declared Content-Length and for a
 * chunked body. A declared oversize body never reaches the downstream service.
 *
 * **Validates: Requirements R51, R24**
 */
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
import fc from "fast-check";
import { ROUTE_ENTRY_LOCALS_KEY } from "../src/authorization/route-registry.ts";
import type {
  BodyClass,
  RouteEntry,
} from "../src/authorization/route-registry.ts";
import { bodyLimit, resolveBodyLimits } from "../src/middleware/body-limit.ts";
import type { StreamedBodyClass } from "../src/middleware/body-limit.ts";
import { createDownstreamProxy } from "../src/middleware/downstream-proxy.ts";

const NUM_RUNS = 100;
const CHUNK_BYTES = 16;

// Small, distinct limits per class. Document is unset, so it uses the default.
const DEFAULT_LIMIT = 64;
const limits = resolveBodyLimits(
  {
    BODY_LIMIT_UPLOAD_IMAGE_BYTES: 96,
    BODY_LIMIT_UPLOAD_EVIDENCE_BYTES: 40,
  },
  DEFAULT_LIMIT,
);
const CLASSES = [
  "upload-document",
  "upload-image",
  "upload-evidence",
] as const satisfies readonly StreamedBodyClass[];

let upstream: http.Server;
let gateway: http.Server;
let upstreamHits = 0;
let upstreamBytes = 0;
let gatewayPort = 0;

const silent = () =>
  createLogger({
    service: "api-gateway",
    level: "silent",
    write: () => undefined,
  });

before(async () => {
  upstream = http.createServer((req, res) => {
    upstreamHits += 1;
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
      logger: silent(),
      timeoutMs: 5000,
    }),
  );
  app.use(errorHandler(silent()));
  gateway = http.createServer(app);
  await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", r));
  gatewayPort = (gateway.address() as AddressInfo).port;
});

after(() => {
  gateway.closeAllConnections();
  upstream.closeAllConnections();
  gateway.close();
  upstream.close();
});

interface Outcome {
  readonly status: number | undefined;
  readonly body: string;
}

/** Sends `size` bytes either with Content-Length or chunked. A reset gives status undefined. */
function send(
  bodyClass: StreamedBodyClass,
  size: number,
  chunked: boolean,
): Promise<Outcome> {
  return new Promise((resolve) => {
    const headers: Record<string, string | number> = {
      "content-type": "application/octet-stream",
    };
    if (chunked) headers["transfer-encoding"] = "chunked";
    else headers["content-length"] = size;
    const req = http.request(
      {
        host: "127.0.0.1",
        port: gatewayPort,
        method: "POST",
        path: `/api/v1/up/${bodyClass}`,
        headers,
        agent: false,
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on("data", (c: Buffer) => parts.push(c));
        const done = () =>
          resolve({
            status: res.statusCode,
            body: Buffer.concat(parts).toString("utf8"),
          });
        res.on("end", done);
        res.on("error", done);
        res.on("close", done);
      },
    );
    req.on("error", () => resolve({ status: undefined, body: "" }));
    if (chunked) {
      for (let sent = 0; sent < size; sent += CHUNK_BYTES) {
        req.write(Buffer.alloc(Math.min(CHUNK_BYTES, size - sent), 1));
      }
      req.end();
    } else {
      req.end(Buffer.alloc(size, 1));
    }
  });
}

/** Sizes concentrated around the boundary, plus the full small range. */
const sizeFor = (limit: number): fc.Arbitrary<number> =>
  fc.oneof(
    fc.integer({ min: 0, max: limit * 2 }),
    fc.integer({ min: limit - 2, max: limit + 2 }).map((n) => Math.max(0, n)),
  );

describe("body limit boundary property (Property 25, R51, R24)", () => {
  test("accepts iff size <= class limit, else 413 PAYLOAD_TOO_LARGE (Content-Length and chunked)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .constantFrom(...CLASSES)
          .chain((cls) => fc.tuple(fc.constant(cls), sizeFor(limits[cls]))),
        fc.boolean(),
        async ([bodyClass, size], chunked) => {
          const limit = limits[bodyClass];
          upstreamHits = 0;
          upstreamBytes = -1;
          const outcome = await send(bodyClass, size, chunked);

          if (size <= limit) {
            assert.equal(outcome.status, 200, `${bodyClass} ${size} accepted`);
            assert.equal(upstreamHits, 1);
            assert.equal(upstreamBytes, size, "forwarded byte for byte");
            return;
          }
          // A chunked sender may see the connection closed after the 413, which is also a
          // rejection. A received status must be 413.
          if (outcome.status === undefined) {
            assert.equal(chunked, true, "declared oversize must get a 413");
          } else {
            assert.equal(outcome.status, 413, `${bodyClass} ${size} rejected`);
            assert.ok(outcome.body.includes("PAYLOAD_TOO_LARGE"));
          }
          if (!chunked) {
            assert.equal(upstreamHits, 0, "no downstream call on early reject");
          } else {
            assert.ok(
              upstreamBytes <= limit + CHUNK_BYTES,
              "no more than the limit plus one chunk forwarded",
            );
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
