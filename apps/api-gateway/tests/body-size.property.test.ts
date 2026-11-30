/**
 * Property 16: Request body size limit is a hard boundary.
 * A JSON body is accepted iff its size in bytes is <= the configured maximum; otherwise the
 * gateway answers 413 PAYLOAD_TOO_LARGE through the shared errorHandler.
 *
 * **Validates: Requirements 24**
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import {
  correlationIdMiddleware,
  errorHandler,
} from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import express from "express";
import fc from "fast-check";
import { bodySizeLimit } from "../src/middleware/rate-limit.ts";

const NUM_RUNS = 100;
// `{"a":""}` is 8 bytes of structure around the padding string.
const MIN_BODY_BYTES = 8;

const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};

/** Builds a valid JSON body of exactly `bytes` UTF-8 bytes (bytes >= 8). */
function jsonBodyOfSize(bytes: number): string {
  const body = `{"a":"${"x".repeat(bytes - MIN_BODY_BYTES)}"}`;
  assert.equal(Buffer.byteLength(body, "utf8"), bytes);
  return body;
}

describe("bodySizeLimit property (Property 16, R24)", () => {
  test("accepts iff size <= limit, otherwise 413 PAYLOAD_TOO_LARGE", async () => {
    // One server for all runs; the limiter under test is swapped per run.
    let current: express.RequestHandler = bodySizeLimit(MIN_BODY_BYTES);
    const app = express();
    app.use(correlationIdMiddleware());
    app.use((req, res, next) => {
      current(req, res, next);
    });
    app.post("/echo", (_req, res) => {
      res.json({ ok: true });
    });
    app.use(errorHandler(silentLogger));
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/echo`;

    try {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: MIN_BODY_BYTES, max: 4096 }),
          // Mostly the boundary neighbourhood, sometimes far from it.
          fc.oneof(
            { weight: 3, arbitrary: fc.integer({ min: -2, max: 2 }) },
            { weight: 1, arbitrary: fc.integer({ min: -4000, max: 4000 }) },
          ),
          async (limit, delta) => {
            const size = Math.max(MIN_BODY_BYTES, limit + delta);
            current = bodySizeLimit(limit);
            const res = await fetch(url, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: jsonBodyOfSize(size),
            });
            const text = await res.text();
            if (size <= limit) {
              assert.equal(res.status, 200, `size ${size} limit ${limit}`);
            } else {
              assert.equal(res.status, 413, `size ${size} limit ${limit}`);
              assert.ok(
                text.includes("PAYLOAD_TOO_LARGE"),
                `envelope code, got ${text}`,
              );
            }
          },
        ),
        { numRuns: NUM_RUNS },
      );
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});
