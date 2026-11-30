/**
 * PL-002 task 16.1 (R28, R29, N3, S3): audit emission on sensitive 401s and PLATFORM_ADMIN actions.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import {
  InMemoryAuditPublisher,
  LogAuditPublisher,
} from "../src/audit/audit-emitter.ts";
import type {
  AuditEventDraft,
  AuditPublisher,
} from "../src/audit/audit-emitter.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import type { PlatformRole } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

const USER = "00000000-0000-4000-8000-0000000000cc";

async function withGateway<T>(
  publisher: AuditPublisher,
  role: PlatformRole | undefined,
  run: (url: string, token: string) => Promise<T>,
): Promise<T> {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  });
  const { logger, metrics } = createObservability(config);
  const authProvider = await TestAuthProvider.create();
  const token = await authProvider.issueToken({ sub: USER });
  const client = new StubOrganizationServiceClient();
  if (role === "PLATFORM_ADMIN") {
    // A1 R47: PLATFORM_ADMIN access comes from platformRoles, with no membership (R68).
    client.setSnapshot(USER, {
      accountStatus: "ACTIVE",
      platformRoles: ["PLATFORM_ADMIN"],
      memberships: [],
    });
  } else if (role !== undefined) {
    client.setSnapshot(USER, {
      accountStatus: "ACTIVE",
      platformRoles: [],
      memberships: [
        {
          organizationId: "org-1",
          organizationType: "DONOR",
          role,
          organizationStatus: "VERIFIED",
        },
      ],
    });
  }
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    authProvider,
    organizationServiceClient: client,
    auditPublisher: publisher,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${port}`, token);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("audit emitter wiring", () => {
  test("401 on a sensitive route emits an event with a null actor", async () => {
    const sink = new InMemoryAuditPublisher();
    await withGateway(sink, undefined, async (url) => {
      const res = await fetch(`${url}/api/v1/ai/suggest?email=a@b.com`, {
        headers: { authorization: "Bearer not-a-token" },
      });
      assert.equal(res.status, 401);
    });
    assert.equal(sink.events.length, 1);
    const event = sink.events[0] as AuditEventDraft;
    assert.equal(event.eventType, "AuditEventRecorded");
    assert.equal(event.payload.action, "AUTH_FAILURE_SENSITIVE_ROUTE");
    assert.equal(event.payload.actorUserId, null);
    assert.equal(event.payload.reasonCode, "UNAUTHENTICATED");
    // R63: the registry route template, not the request path.
    assert.equal(event.payload.path, "/api/v1/ai/**");
    assert.ok(!JSON.stringify(event).includes("a@b.com"));
    assert.ok(!JSON.stringify(event).includes("not-a-token"));
  });

  test("401 on a general route emits nothing", async () => {
    const sink = new InMemoryAuditPublisher();
    await withGateway(sink, undefined, async (url) => {
      const res = await fetch(`${url}/api/v1/donations`);
      assert.equal(res.status, 401);
    });
    assert.equal(sink.events.length, 0);
  });

  test("PLATFORM_ADMIN request emits an event whose actor is the token subject, not a header", async () => {
    const sink = new InMemoryAuditPublisher();
    await withGateway(sink, "PLATFORM_ADMIN", async (url, token) => {
      await fetch(`${url}/api/v1/audit/events`, {
        headers: {
          authorization: `Bearer ${token}`,
          "x-user-id": "attacker",
          "x-audit-actor": "attacker",
        },
      });
    });
    assert.equal(sink.events.length, 1);
    const event = sink.events[0] as AuditEventDraft;
    assert.equal(event.payload.action, "ADMIN_ACTION");
    assert.equal(event.payload.outcome, "ALLOWED");
    assert.equal(event.payload.actorUserId, USER);
    assert.ok(!JSON.stringify(event).includes("attacker"));
  });

  test("a non-admin authorized request emits nothing", async () => {
    const sink = new InMemoryAuditPublisher();
    await withGateway(sink, "DONOR_ADMIN", async (url, token) => {
      await fetch(`${url}/api/v1/donations`, {
        headers: { authorization: `Bearer ${token}` },
      });
    });
    assert.equal(sink.events.length, 0);
  });

  test("a throwing or rejecting publisher never breaks the request", async () => {
    const throwing: AuditPublisher = {
      publish: () => {
        throw new Error("boom");
      },
    };
    const rejecting: AuditPublisher = {
      publish: () => Promise.reject(new Error("boom")),
    };
    for (const publisher of [throwing, rejecting]) {
      await withGateway(publisher, "PLATFORM_ADMIN", async (url, token) => {
        const admin = await fetch(`${url}/api/v1/audit/events`, {
          headers: { authorization: `Bearer ${token}` },
        });
        assert.notEqual(admin.status, 500);
        const denied = await fetch(`${url}/api/v1/ai/x`);
        assert.equal(denied.status, 401);
      });
    }
  });
});

describe("LogAuditPublisher", () => {
  test("logs a redacted draft", () => {
    const lines: Record<string, unknown>[] = [];
    const logger = {
      debug: () => undefined,
      info: (_msg: string, fields?: Record<string, unknown>) => {
        lines.push(fields ?? {});
      },
      warn: () => undefined,
      error: () => undefined,
    };
    new LogAuditPublisher(logger as never).publish({
      eventType: "AuditEventRecorded",
      schemaVersion: 1,
      aggregateId: "a",
      correlationId: "c",
      payload: {
        action: "ADMIN_ACTION",
        outcome: "ALLOWED",
        actorUserId: USER,
        method: "GET",
        path: "/x",
        routeClass: "general",
        correlationId: "c",
        occurredAt: "2026-01-01T00:00:00.000Z",
        // sensitive key smuggled in to prove the log fallback redacts
        ...({ phone: "+911234567890" } as object),
      },
    });
    assert.equal(lines.length, 1);
    assert.ok(!JSON.stringify(lines[0]).includes("911234567890"));
  });
});
