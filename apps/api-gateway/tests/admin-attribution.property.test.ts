/**
 * PL-002 task 16.4, Property 20: admin action attribution is identity-bound.
 *
 * **Validates: Requirements 29**
 *
 * For any PLATFORM_ADMIN request carrying arbitrary actor-shaped headers and body fields, the
 * audited actor equals the verified token's userId, and no client-supplied value reaches the event.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import fc from "fast-check";
import { createApp } from "../src/app.ts";
import { InMemoryAuditPublisher } from "../src/audit/audit-emitter.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

const NUM_RUNS = 100;
const ACTOR_HEADERS = [
  "x-user-id",
  "x-impersonate",
  "x-impersonate-user",
  "x-audit-actor",
  "x-actor-id",
  "x-forwarded-user",
] as const;
const ACTOR_BODY_KEYS = [
  "actorUserId",
  "userId",
  "actor",
  "impersonate",
  "impersonatedUserId",
  "auditActor",
  "sub",
] as const;

// Marker values are unlikely to occur in any legitimate event field.
const markerArb = fc
  .stringMatching(/^[a-z0-9]{12,24}$/)
  .map((s) => `forged-${s}`);

let server: Server;
let baseUrl: string;
let authProvider: TestAuthProvider;
const sink = new InMemoryAuditPublisher();
const client = new StubOrganizationServiceClient();

before(async () => {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  });
  const { logger, metrics } = createObservability(config);
  authProvider = await TestAuthProvider.create();
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    authProvider,
    organizationServiceClient: client,
    auditPublisher: sink,
  });
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("Property 20: admin action attribution is identity-bound", () => {
  it("audited actor is the verified token userId, never a client-supplied value", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid({ version: 4 }),
        fc.dictionary(fc.constantFrom(...ACTOR_HEADERS), markerArb),
        fc.dictionary(fc.constantFrom(...ACTOR_BODY_KEYS), markerArb),
        fc.constantFrom("GET", "POST"),
        async (userId, headers, bodyFields, method) => {
          client.setSnapshot(userId, {
            accountStatus: "ACTIVE",
            // A1 R47: PLATFORM_ADMIN access comes from platformRoles.
            platformRoles: ["PLATFORM_ADMIN"],
            memberships: [],
          });
          const token = await authProvider.issueToken({ sub: userId });
          sink.events.length = 0;
          const res = await fetch(`${baseUrl}/api/v1/audit/events`, {
            method,
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              ...headers,
            },
            ...(method === "POST" ? { body: JSON.stringify(bodyFields) } : {}),
          });
          await res.arrayBuffer();

          assert.equal(sink.events.length, 1);
          const event = sink.events[0];
          assert.ok(event !== undefined);
          assert.equal(event.payload.action, "ADMIN_ACTION");
          assert.equal(event.payload.actorUserId, userId);
          const serialized = JSON.stringify(event);
          for (const value of [
            ...Object.values(headers),
            ...Object.values(bodyFields),
          ]) {
            assert.ok(!serialized.includes(value));
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
