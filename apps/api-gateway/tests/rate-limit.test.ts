import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  correlationIdMiddleware,
  errorHandler,
} from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import express from "express";
import {
  bodySizeLimit,
  classifyRoute,
  deriveClientAddress,
  InMemoryCounterStore,
  rateLimiter,
} from "../src/middleware/rate-limit.ts";
import type { RateLimitCounterStore } from "../src/middleware/rate-limit.ts";

interface Captured {
  readonly warnings: string[];
  readonly raw: string[];
  readonly logger: Logger;
}

function captureLogger(): Captured {
  const warnings: string[] = [];
  const raw: string[] = [];
  const logger: Logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: (msg, fields) => {
      warnings.push(msg);
      raw.push(JSON.stringify({ msg, ...fields }));
    },
    error: () => undefined,
    child: () => logger,
  };
  return { warnings, raw, logger };
}

const failingStore: RateLimitCounterStore = {
  increment: () => Promise.reject(new Error("redis down")),
};

async function withApp<T>(
  setup: (app: express.Express) => void,
  run: (url: string) => Promise<T>,
): Promise<T> {
  const { logger } = captureLogger();
  const app = express();
  app.use(correlationIdMiddleware());
  setup(app);
  app.use(errorHandler(logger));
  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as import("node:net").AddressInfo;
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

const ok = (_req: express.Request, res: express.Response): void => {
  res.json({ ok: true });
};

describe("classifyRoute", () => {
  test("sensitive routes", () => {
    for (const path of [
      "/api/v1/auth/session",
      "/api/v1/auth/refresh",
      "/api/v1/me/active-organization",
      "/api/v1/ai/suggest",
      "/api/v1/reservations/abc/pickup-details",
      "/api/v1/delivery-tasks/t1/route-details",
    ]) {
      assert.equal(classifyRoute(path), "sensitive", path);
    }
  });
  test("general routes", () => {
    for (const path of [
      "/api/v1/me",
      "/api/v1/donations",
      "/api/v1/reservations/abc",
      "/api/v1/aids",
    ]) {
      assert.equal(classifyRoute(path), "general", path);
    }
  });
});

describe("deriveClientAddress (R50)", () => {
  test("zero hops ignores X-Forwarded-For", () => {
    assert.equal(
      deriveClientAddress("10.0.0.1", "1.1.1.1, 2.2.2.2", 0),
      "10.0.0.1",
    );
  });

  test("N hops takes the Nth entry from the right and ignores spoofed entries to the left", () => {
    assert.equal(
      deriveClientAddress("10.0.0.1", "6.6.6.6, 1.1.1.1, 2.2.2.2", 1),
      "2.2.2.2",
    );
    assert.equal(
      deriveClientAddress("10.0.0.1", "6.6.6.6, 1.1.1.1, 2.2.2.2", 2),
      "1.1.1.1",
    );
  });

  test("fewer entries than hops falls back to the connection address", () => {
    assert.equal(deriveClientAddress("10.0.0.1", "1.1.1.1", 2), "10.0.0.1");
    assert.equal(deriveClientAddress("10.0.0.1", undefined, 1), "10.0.0.1");
  });
});

describe("rateLimiter (R21, R22, R40)", () => {
  test("allows up to max, then 429 RATE_LIMITED with Retry-After", async () => {
    const { logger } = captureLogger();
    const store = new InMemoryCounterStore(() => 10_000);
    await withApp(
      (app) => {
        app.use(
          rateLimiter({
            policies: { general: { windowSeconds: 60, max: 2 } },
            store,
            logger,
            nowMs: () => 10_000,
          }),
        );
        app.get("/api/v1/donations", ok);
      },
      async (url) => {
        const statuses: number[] = [];
        let last: Response | undefined;
        for (let i = 0; i < 3; i += 1) {
          last = await fetch(`${url}/api/v1/donations`);
          statuses.push(last.status);
        }
        assert.deepEqual(statuses, [200, 200, 429]);
        assert.equal(last?.headers.get("retry-after"), "50");
        const body = (await last?.json()) as { error: { code: string } };
        assert.equal(body.error.code, "RATE_LIMITED");
      },
    );
  });

  test("a new window resets the count", async () => {
    const { logger } = captureLogger();
    let now = 0;
    const store = new InMemoryCounterStore(() => now);
    await withApp(
      (app) => {
        app.use(
          rateLimiter({
            policies: { general: { windowSeconds: 10, max: 1 } },
            store,
            logger,
            nowMs: () => now,
          }),
        );
        app.get("/x", ok);
      },
      async (url) => {
        assert.equal((await fetch(`${url}/x`)).status, 200);
        assert.equal((await fetch(`${url}/x`)).status, 429);
        now = 10_000;
        assert.equal((await fetch(`${url}/x`)).status, 200);
      },
    );
  });

  test("a class without a configured policy is not limited", async () => {
    const { logger } = captureLogger();
    await withApp(
      (app) => {
        app.use(rateLimiter({ policies: {}, logger }));
        app.get("/x", ok);
      },
      async (url) => {
        for (let i = 0; i < 5; i += 1) {
          assert.equal((await fetch(`${url}/x`)).status, 200);
        }
      },
    );
  });

  test("Redis down: general proceeds with a warning", async () => {
    const captured = captureLogger();
    await withApp(
      (app) => {
        app.use(
          rateLimiter({
            policies: { general: { windowSeconds: 60, max: 1 } },
            store: failingStore,
            logger: captured.logger,
          }),
        );
        app.get("/x", ok);
      },
      async (url) => {
        for (let i = 0; i < 3; i += 1) {
          assert.equal((await fetch(`${url}/x`)).status, 200);
        }
        assert.equal(captured.warnings.length, 3);
      },
    );
  });

  test("Redis down: sensitive is enforced by the in-memory fallback", async () => {
    const captured = captureLogger();
    await withApp(
      (app) => {
        app.use(
          rateLimiter({
            policies: { sensitive: { windowSeconds: 60, max: 2 } },
            store: failingStore,
            logger: captured.logger,
          }),
        );
        app.post("/api/v1/auth/session", ok);
      },
      async (url) => {
        const statuses: number[] = [];
        for (let i = 0; i < 3; i += 1) {
          const res = await fetch(`${url}/api/v1/auth/session`, {
            method: "POST",
          });
          statuses.push(res.status);
        }
        assert.deepEqual(statuses, [200, 200, 429]);
        assert.ok(captured.warnings.length > 0);
      },
    );
  });

  test("keys and logs hold no raw token or address", async () => {
    const captured = captureLogger();
    const keys: string[] = [];
    const store: RateLimitCounterStore = {
      increment: (key) => {
        keys.push(key);
        return Promise.reject(new Error("down"));
      },
    };
    await withApp(
      (app) => {
        app.use(
          rateLimiter({
            policies: { general: { windowSeconds: 60, max: 1 } },
            store,
            logger: captured.logger,
          }),
        );
        app.get("/x", ok);
      },
      async (url) => {
        await fetch(`${url}/x`, {
          headers: { Authorization: "Bearer secret-token-value" },
        });
        const all = [...keys, ...captured.raw].join(" ");
        assert.ok(!all.includes("secret-token-value"));
        assert.ok(!all.includes("127.0.0.1"));
        assert.match(keys[0] ?? "", /^rl:general:[0-9a-f]{32}:\d+$/);
      },
    );
  });
});

describe("bodySizeLimit (R24)", () => {
  const setup = (app: express.Express): void => {
    app.use(bodySizeLimit(100));
    app.post("/x", ok);
  };
  const jsonOfBytes = (bytes: number): string =>
    JSON.stringify({ a: "x".repeat(bytes - 8) });

  test("body at the limit passes, one byte over is 413 PAYLOAD_TOO_LARGE", async () => {
    await withApp(setup, async (url) => {
      const send = (body: string) =>
        fetch(`${url}/x`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
      assert.equal((await send(jsonOfBytes(100))).status, 200);
      const over = await send(jsonOfBytes(101));
      assert.equal(over.status, 413);
      const body = (await over.json()) as { error: { code: string } };
      assert.equal(body.error.code, "PAYLOAD_TOO_LARGE");
    });
  });
});
