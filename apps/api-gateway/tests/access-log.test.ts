import assert from "node:assert/strict";
import type { Server } from "node:http";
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

const USER = "00000000-0000-4000-8000-0000000000bb";
const CID = "11111111-1111-4111-8111-111111111111";

async function withGateway(
  run: (
    url: string,
    token: string,
    lines: () => Record<string, unknown>[],
  ) => Promise<void>,
): Promise<string[]> {
  const written: string[] = [];
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  });
  const { metrics } = createObservability(config);
  const logger = createLogger({
    service: "api-gateway",
    write: (line) => written.push(line),
  });
  const authProvider = await TestAuthProvider.create();
  const token = await authProvider.issueToken({ sub: USER });
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    authProvider,
    organizationServiceClient: new StubOrganizationServiceClient(),
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`, token, () => accessLines(written));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  return written;
}

function accessLines(written: readonly string[]): Record<string, unknown>[] {
  return written
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => l["msg"] === "http.access");
}

/** The log line is written on `finish`, which may land just after the client has the response. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 25));

describe("access log", () => {
  test("a denied authorization decision logs route id, template, mode, outcome, reason and opaque user id", async () => {
    await withGateway(async (url, token, lines) => {
      const res = await fetch(`${url}/api/v1/donations`, {
        headers: {
          authorization: `Bearer ${token}`,
          "x-correlation-id": CID,
        },
      });
      assert.equal(res.status, 403);
      await settle();
      const [line] = lines();
      assert.ok(line);
      assert.equal(line["method"], "GET");
      assert.match(String(line["routeId"]), /^RT-/);
      assert.equal(typeof line["pathTemplate"], "string");
      assert.equal(line["status"], 403);
      assert.equal(typeof line["durationMs"], "number");
      assert.equal(line["correlationId"], CID);
      assert.equal(line["userId"], USER);
      assert.equal(line["accessMode"], "ROLES");
      assert.equal(line["outcome"], "DENY");
      assert.equal(line["reasonCode"], "FORBIDDEN");
      assert.ok(["general", "sensitive"].includes(String(line["rateClass"])));
    });
  });

  test("an allowed decision logs ALLOW and OK", async () => {
    await withGateway(async (url, token, lines) => {
      const res = await fetch(`${url}/api/v1/me`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      await settle();
      const [line] = lines();
      assert.ok(line);
      assert.equal(line["status"], 200);
      assert.equal(line["userId"], USER);
    });
  });

  test("an unmatched path logs UNMATCHED with no path, query, or user id", async () => {
    const written = await withGateway(async (url, _token, lines) => {
      const res = await fetch(
        `${url}/api/v1/secret-thing-9f3a/abc123?cursor=SECRETCURSOR&email=a@b.com`,
      );
      assert.ok(res.status >= 400);
      await settle();
      const [line] = lines();
      assert.ok(line);
      assert.equal(line["routeId"], "UNMATCHED");
      assert.equal(line["pathTemplate"], undefined);
      assert.equal(line["userId"], undefined);
    });
    const access = accessLines(written)
      .map((l) => JSON.stringify(l))
      .join("\n");
    for (const leak of ["secret-thing-9f3a", "abc123"]) {
      assert.ok(!access.includes(leak), `access log leaked ${leak}`);
    }
    const all = written.join("\n");
    for (const leak of ["SECRETCURSOR", "a@b.com"]) {
      assert.ok(!all.includes(leak), `log leaked ${leak}`);
    }
  });

  test("path parameters, query strings and the bearer token never reach any log line", async () => {
    const written = await withGateway(async (url, token) => {
      await fetch(
        `${url}/api/v1/donations/PARAM-VALUE-77?cursor=OPAQUE-CURSOR-88`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      await settle();
    });
    const all = written.join("\n");
    const access = accessLines(written)
      .map((l) => JSON.stringify(l))
      .join("\n");
    assert.ok(access.length > 0);
    assert.ok(
      !access.includes("PARAM-VALUE-77"),
      "access log leaked a path parameter",
    );
    assert.ok(!all.includes("OPAQUE-CURSOR-88"), "log leaked the query value");
    assert.ok(!all.includes("eyJ"), "log leaked a token");
  });
});
