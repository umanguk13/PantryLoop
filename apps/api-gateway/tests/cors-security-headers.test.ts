import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import express from "express";
import {
  ACTIVE_ORGANIZATION_HEADER,
  cors,
  parseAllowedOrigins,
} from "../src/middleware/cors.ts";
import { securityHeaders } from "../src/middleware/security-headers.ts";

const ALLOWED = "https://app.example.com, https://admin.example.com/";

function listen(app: express.Express): Promise<Server> {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}
const base = (s: Server): string =>
  `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

describe("cors middleware (R23, R38)", () => {
  let server: Server;
  before(async () => {
    const app = express();
    app.use(cors(ALLOWED));
    app.get("/x", (_req, res) => {
      res.json({ ok: true });
    });
    server = await listen(app);
  });
  after(() => {
    server.close();
  });

  test("allowed origin gets Allow-Origin, credentials and Vary", async () => {
    const res = await fetch(`${base(server)}/x`, {
      headers: { Origin: "https://admin.example.com" },
    });
    assert.equal(
      res.headers.get("access-control-allow-origin"),
      "https://admin.example.com",
    );
    assert.equal(res.headers.get("access-control-allow-credentials"), "true");
    assert.match(res.headers.get("vary") ?? "", /Origin/);
    assert.match(
      res.headers.get("access-control-expose-headers") ?? "",
      /Retry-After/,
    );
  });

  test("unlisted origin and missing origin get no CORS grant but keep Vary", async () => {
    for (const headers of [
      { Origin: "https://evil.example.com" },
      { Origin: "https://app.example.com.evil.com" },
      {},
    ]) {
      const res = await fetch(`${base(server)}/x`, { headers });
      assert.equal(res.headers.get("access-control-allow-origin"), null);
      assert.equal(res.headers.get("access-control-allow-credentials"), null);
      assert.match(res.headers.get("vary") ?? "", /Origin/);
    }
  });

  test("preflight from allowed origin returns 204 with allowed headers", async () => {
    const res = await fetch(`${base(server)}/x`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://app.example.com",
        "Access-Control-Request-Method": "POST",
      },
    });
    assert.equal(res.status, 204);
    const allowHeaders = res.headers.get("access-control-allow-headers") ?? "";
    for (const h of [
      "Authorization",
      "Content-Type",
      "x-correlation-id",
      ACTIVE_ORGANIZATION_HEADER,
      "Idempotency-Key",
      "Accept-Language",
      "X-Client-Platform",
    ]) {
      assert.ok(allowHeaders.includes(h), `missing ${h}`);
    }
  });

  test("preflight from unlisted origin gets no grant", async () => {
    const res = await fetch(`${base(server)}/x`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.com" },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    assert.equal(res.headers.get("access-control-allow-headers"), null);
  });

  test("parseAllowedOrigins drops wildcards and invalid entries, normalizes trailing slash", () => {
    const set = parseAllowedOrigins("*, https://*.a.com, nope, https://b.com/");
    assert.deepEqual([...set], ["https://b.com"]);
    assert.equal(parseAllowedOrigins(undefined).size, 0);
  });
});

describe("security headers middleware (R38)", () => {
  async function get(nodeEnv: string): Promise<Response> {
    const app = express();
    app.use(securityHeaders(nodeEnv));
    app.get("/x", (_req, res) => {
      res.json({});
    });
    const server = await listen(app);
    try {
      return await fetch(`${base(server)}/x`);
    } finally {
      server.close();
    }
  }

  test("sets base headers and HSTS only in production", async () => {
    const prod = await get("production");
    assert.equal(prod.headers.get("x-content-type-options"), "nosniff");
    assert.equal(prod.headers.get("x-frame-options"), "DENY");
    assert.equal(prod.headers.get("referrer-policy"), "no-referrer");
    assert.ok(prod.headers.get("strict-transport-security"));

    const dev = await get("development");
    assert.equal(dev.headers.get("x-content-type-options"), "nosniff");
    assert.equal(dev.headers.get("strict-transport-security"), null);
  });
});
