/**
 * Property 17: Per-route timeout is a hard boundary.
 * For a timeout T and a downstream response delay D, the gateway forwards the response iff
 * D < T, otherwise it answers 504 UPSTREAM_TIMEOUT.
 *
 * Delays are generated well below or well above T (MARGIN_MS) so scheduler jitter cannot
 * flip the outcome. The downstream is a real local HTTP server that waits D ms before it
 * answers, and the timeout is applied through the real createDownstreamProxy.
 *
 * **Validates: Requirements 25**
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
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
import { createDownstreamProxy } from "../src/middleware/downstream-proxy.ts";
import type { DownstreamRoute } from "../src/middleware/downstream-proxy.ts";

const NUM_RUNS = 100;
/** Distance kept between D and T to avoid timer flakiness. */
const MARGIN_MS = 70;
const PREFIX = "/api/v1/organizations";

const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve((server.address() as AddressInfo).port),
    );
  });
}

describe("downstream timeout property (Property 17, R25)", () => {
  test("forwarded iff D < T, otherwise 504 UPSTREAM_TIMEOUT (100 runs)", async () => {
    // Slow stub: answers 200 after `?d=<ms>` milliseconds.
    const timers = new Set<NodeJS.Timeout>();
    const stub = createServer((req, res) => {
      const delay = Number(
        new URL(req.url ?? "/", "http://x").searchParams.get("d"),
      );
      const timer = setTimeout(() => {
        timers.delete(timer);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ stub: "ok" }));
      }, delay);
      timers.add(timer);
      res.on("close", () => {
        clearTimeout(timer);
        timers.delete(timer);
      });
    });
    const stubPort = await listen(stub);
    const baseUrl = `http://127.0.0.1:${stubPort}`;

    // One gateway for all runs; the proxy under test is swapped per run.
    let current: express.RequestHandler = (_req, _res, next) => next();
    const app = express();
    app.use(correlationIdMiddleware());
    app.use((req, res, next) => {
      current(req, res, next);
    });
    app.use(errorHandler(silentLogger));
    const gateway = createServer(app);
    const gatewayPort = await listen(gateway);

    try {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 100, max: 220 }),
          fc.boolean(),
          fc.boolean(),
          fc.integer({ min: 0, max: 60 }),
          async (timeout, perRoute, slow, jitter) => {
            // Below: D in [0, T - MARGIN]. Above: D in [T + MARGIN, T + MARGIN + 60].
            const delay = slow
              ? timeout + MARGIN_MS + jitter
              : Math.min(jitter, timeout - MARGIN_MS);
            const route: DownstreamRoute = {
              prefix: PREFIX,
              service: "organization-service",
              baseUrl,
              ...(perRoute ? { timeoutMs: timeout } : {}),
            };
            // Per-route override wins over a deliberately different proxy-wide value.
            current = createDownstreamProxy({
              routes: [route],
              logger: silentLogger,
              timeoutMs: perRoute ? 5000 : timeout,
            });
            const res = await fetch(
              `http://127.0.0.1:${gatewayPort}${PREFIX}/slow?d=${delay}`,
            );
            const text = await res.text();
            const label = `T=${timeout} D=${delay} perRoute=${perRoute}`;
            if (delay < timeout) {
              assert.equal(res.status, 200, label);
              assert.deepEqual(JSON.parse(text), { stub: "ok" }, label);
            } else {
              assert.equal(res.status, 504, label);
              assert.ok(text.includes("UPSTREAM_TIMEOUT"), `${label} ${text}`);
            }
          },
        ),
        { numRuns: NUM_RUNS },
      );
    } finally {
      for (const timer of timers) clearTimeout(timer);
      stub.closeAllConnections();
      gateway.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => stub.close(() => resolve())),
        new Promise<void>((resolve) => gateway.close(() => resolve())),
      ]);
    }
  });
});
