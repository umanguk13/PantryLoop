/**
 * Timeout classes (task 23.2, R52, R25, A1.D5).
 * The resolver is pure. One end-to-end case checks that a class value reaches the proxy and
 * that expiry still answers 504 UPSTREAM_TIMEOUT.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import {
  correlationIdMiddleware,
  errorHandler,
} from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import express from "express";
import {
  createDownstreamProxy,
  resolveTimeoutMs,
} from "../src/middleware/downstream-proxy.ts";
import type { TimeoutConfig } from "../src/middleware/downstream-proxy.ts";

const base: TimeoutConfig = { UPSTREAM_TIMEOUT_MS: 5000 };

describe("resolveTimeoutMs (R52)", () => {
  test("every class falls back to UPSTREAM_TIMEOUT_MS while its value is unset", () => {
    for (const timeoutClass of ["default", "ai", "upload"] as const) {
      for (const rateClass of ["general", "sensitive"] as const) {
        assert.equal(resolveTimeoutMs({ rateClass, timeoutClass }, base), 5000);
      }
    }
  });

  test("ai and upload classes use their own value", () => {
    const config = {
      ...base,
      UPSTREAM_TIMEOUT_AI_MS: 30000,
      UPSTREAM_TIMEOUT_UPLOAD_MS: 20000,
    };
    assert.equal(
      resolveTimeoutMs({ rateClass: "sensitive", timeoutClass: "ai" }, config),
      30000,
    );
    assert.equal(
      resolveTimeoutMs(
        { rateClass: "general", timeoutClass: "upload" },
        config,
      ),
      20000,
    );
  });

  test("a class value is not used by the other classes", () => {
    const config = { ...base, UPSTREAM_TIMEOUT_AI_MS: 30000 };
    assert.equal(
      resolveTimeoutMs(
        { rateClass: "general", timeoutClass: "default" },
        config,
      ),
      5000,
    );
    assert.equal(
      resolveTimeoutMs(
        { rateClass: "general", timeoutClass: "upload" },
        config,
      ),
      5000,
    );
  });

  test("the default class keeps the general and sensitive overrides", () => {
    const config = {
      ...base,
      UPSTREAM_TIMEOUT_GENERAL_MS: 3000,
      UPSTREAM_TIMEOUT_SENSITIVE_MS: 2000,
    };
    assert.equal(
      resolveTimeoutMs(
        { rateClass: "general", timeoutClass: "default" },
        config,
      ),
      3000,
    );
    assert.equal(
      resolveTimeoutMs(
        { rateClass: "sensitive", timeoutClass: "default" },
        config,
      ),
      2000,
    );
  });

  test("a set class value wins over the rate-class override, an unset one defers to it", () => {
    const config = { ...base, UPSTREAM_TIMEOUT_SENSITIVE_MS: 2000 };
    assert.equal(
      resolveTimeoutMs({ rateClass: "sensitive", timeoutClass: "ai" }, config),
      2000,
    );
    assert.equal(
      resolveTimeoutMs(
        { rateClass: "sensitive", timeoutClass: "ai" },
        { ...config, UPSTREAM_TIMEOUT_AI_MS: 30000 },
      ),
      30000,
    );
  });
});

describe("timeout class reaches the proxy", () => {
  const silent: Logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    child: () => silent,
  };

  test("a slow upstream passes under the class timeout and gives 504 under a short one", async () => {
    const stub = createServer((_req, res) => {
      setTimeout(() => res.end("{}"), 300);
    });
    await new Promise<void>((r) => stub.listen(0, "127.0.0.1", () => r()));
    const baseUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

    const gatewayFor = async (config: TimeoutConfig) => {
      const app = express();
      app.use(correlationIdMiddleware());
      app.use(
        createDownstreamProxy({
          routes: [
            {
              prefix: "/api/v1/ai",
              service: "ai-intelligence-service",
              baseUrl,
              timeoutMs: resolveTimeoutMs(
                { rateClass: "sensitive", timeoutClass: "ai" },
                config,
              ),
            },
          ],
          logger: silent,
          timeoutMs: config.UPSTREAM_TIMEOUT_MS,
        }),
      );
      app.use(errorHandler(silent));
      const server = createServer(app);
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      return server;
    };

    // UPSTREAM_TIMEOUT_MS is short; only the ai class value lets the call finish.
    const withClass = await gatewayFor({
      UPSTREAM_TIMEOUT_MS: 100,
      UPSTREAM_TIMEOUT_AI_MS: 2000,
    });
    const without = await gatewayFor({ UPSTREAM_TIMEOUT_MS: 100 });
    try {
      const url = (s: typeof withClass) =>
        `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/v1/ai/x`;
      assert.equal((await fetch(url(withClass))).status, 200);
      const timedOut = await fetch(url(without));
      assert.equal(timedOut.status, 504);
      assert.ok((await timedOut.text()).includes("UPSTREAM_TIMEOUT"));
    } finally {
      for (const s of [stub, withClass, without]) {
        s.closeAllConnections();
        await new Promise<void>((r) => s.close(() => r()));
      }
    }
  });
});
