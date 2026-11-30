/**
 * Property 19: Sensitive values never appear unredacted in any Gateway output channel.
 * For arbitrary tokens, passwords, addresses, phone numbers and emails sent in headers, query
 * strings, JSON bodies and sensitive keys, driven through createApp, none of them appears in any
 * captured structured log line or any emitted audit event payload. A no-store downstream response
 * body carrying a private address is forwarded with no-store and never reaches a log line.
 *
 * **Validates: Requirements 28, 30 (A12, A20), N3, S3, S4**
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import fc from "fast-check";
import { FakeSupabaseAuthClient } from "../src/auth/supabase-auth-client.ts";
import { createApp } from "../src/app.ts";
import { InMemoryAuditPublisher } from "../src/audit/audit-emitter.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

const NUM_RUNS = 100;

const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const NGO = "00000000-0000-4000-8000-0000000000a2";

interface Secrets {
  readonly token: string;
  readonly password: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  /** Names for headers / query / body keys. */
  readonly keys: readonly string[];
}

const alnum = (min: number, max: number): fc.Arbitrary<string> =>
  fc.stringMatching(new RegExp(`^[A-Za-z0-9]{${min},${max}}$`));

const secrets: fc.Arbitrary<Secrets> = fc.record({
  token: alnum(24, 48).map((s) => `tk${s}`),
  password: alnum(10, 24).map((s) => `pw${s}`),
  address: fc
    .tuple(fc.integer({ min: 1, max: 999 }), alnum(8, 12))
    .map(([n, s]) => `Plot ${n} Hidden Lane ${s} Nagar`),
  phone: fc.stringMatching(/^[6-9][0-9]{9}$/).map((digits) => `+91${digits}`),
  email: alnum(6, 12).map((s) => `u${s}@secret-mail.test`),
  keys: fc.subarray(
    [
      "token",
      "access_token",
      "refreshToken",
      "password",
      "address",
      "privateAddress",
      "phone",
      "email",
      "contactEmail",
      "authorization",
      "otp",
    ],
    { minLength: 1 },
  ),
});

/** Strings that must never be found in output. Phone is checked in both forms. */
function forbidden(s: Secrets): string[] {
  return [
    s.token,
    s.password,
    s.address,
    s.phone,
    s.phone.slice(3),
    s.email,
    s.email.split("@")[0] ?? s.email,
  ];
}

const ROUTES = [
  "/api/v1/ai/suggest", // sensitive, unauthenticated: 401 + audit
  "/api/v1/donations", // general, unauthenticated: 401
  "/api/v1/unknown-route", // default-deny 404
  "/api/v1/audit/events", // PLATFORM_ADMIN authorized: ADMIN_ACTION audit
  "/api/v1/auth/session", // credential login
] as const;

type Mode = "bad-token" | "admin-token" | "none";

describe("Property 19: sensitive values never appear in logs or audit payloads", () => {
  const lines: string[] = [];
  const audit = new InMemoryAuditPublisher();
  let gateway: Server;
  let downstream: Server;
  let gatewayUrl = "";
  let adminToken = "";
  let ngoToken = "";
  /** Address the downstream returns on the no-store disclosure endpoint. */
  let downstreamAddress = "";

  before(async () => {
    downstream = createServer((_req, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify({ address: downstreamAddress }));
    });
    await new Promise<void>((resolve) =>
      downstream.listen(0, "127.0.0.1", () => resolve()),
    );
    const downstreamUrl = `http://127.0.0.1:${(downstream.address() as AddressInfo).port}`;

    const config = loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "api-gateway",
      PORT: "3000",
      NODE_ENV: "test",
      LOG_LEVEL: "debug",
      FULFILLMENT_SERVICE_URL: downstreamUrl,
    });
    const logger = createLogger({
      service: "api-gateway",
      level: "debug",
      write: (line: string) => {
        lines.push(line);
      },
    });
    const { metrics } = createObservability(config);
    const authProvider = await TestAuthProvider.create();
    adminToken = await authProvider.issueToken({ sub: ADMIN });
    ngoToken = await authProvider.issueToken({ sub: NGO });
    const org = new StubOrganizationServiceClient();
    org.setSnapshot(ADMIN, {
      accountStatus: "ACTIVE",
      platformRoles: [],
      memberships: [
        {
          organizationId: "org-admin",
          organizationType: "DONOR",
          role: "PLATFORM_ADMIN",
          organizationStatus: "VERIFIED",
        },
      ],
    });
    org.setSnapshot(NGO, {
      accountStatus: "ACTIVE",
      platformRoles: [],
      memberships: [
        {
          organizationId: "org-ngo",
          organizationType: "NGO",
          role: "NGO_ADMIN",
          organizationStatus: "VERIFIED",
        },
      ],
    });
    const app = createApp({
      config,
      logger,
      metrics,
      checks: [],
      isShuttingDown: () => false,
      authProvider,
      organizationServiceClient: org,
      supabaseAuthClient: new FakeSupabaseAuthClient(),
      auditPublisher: audit,
    });
    gateway = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    gatewayUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  });

  after(async () => {
    for (const server of [gateway, downstream]) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  function assertClean(s: Secrets): void {
    const output = [...lines, JSON.stringify(audit.events)];
    for (const value of forbidden(s)) {
      for (const chunk of output) {
        assert.ok(
          !chunk.includes(value),
          `leaked ${JSON.stringify(value)} in ${chunk}`,
        );
      }
    }
  }

  test("requests carrying secrets in headers, query, body and sensitive keys leak nothing", async () => {
    let observedAudit = 0;
    await fc.assert(
      fc.asyncProperty(
        secrets,
        fc.constantFrom(...ROUTES),
        fc.constantFrom<Mode>("bad-token", "admin-token", "none"),
        fc.constantFrom("GET", "POST"),
        fc.boolean(),
        async (s, route, mode, method, malformedBody) => {
          lines.length = 0;
          audit.events.length = 0;

          const headers: Record<string, string> = {
            "x-api-key": s.token,
            cookie: `sid=${s.token}; other=${s.password}`,
            "x-contact-email": s.email,
            "x-contact-phone": s.phone.replace("+", "%2B"),
            "x-address": encodeURIComponent(s.address),
            "content-type": "application/json",
          };
          if (mode === "bad-token")
            headers["authorization"] = `Bearer ${s.token}`;
          if (mode === "admin-token") {
            headers["authorization"] = `Bearer ${adminToken}`;
          }
          const query = new URLSearchParams();
          for (const key of s.keys) {
            query.set(key, `${s.token}|${s.password}|${s.email}`);
          }
          query.set("q", s.address);
          query.set("tel", s.phone);
          const body: Record<string, unknown> = {
            email: s.email,
            password: s.password,
            address: s.address,
            phone: s.phone,
            nested: { token: s.token, contact: { phone: s.phone } },
          };
          for (const key of s.keys) body[key] = s.token;
          const payload = malformedBody
            ? `{"password":"${s.password}","email":"${s.email}",`
            : JSON.stringify(body);

          await fetch(`${gatewayUrl}${route}?${query.toString()}`, {
            method,
            headers,
            ...(method === "POST" ? { body: payload } : {}),
          });
          assertClean(s);
          observedAudit += audit.events.length;
        },
      ),
      { numRuns: NUM_RUNS },
    );
    // Guard against a vacuous pass: audit events must actually have been produced.
    assert.ok(observedAudit > 0, "expected audit events to be exercised");
  });

  test("a no-store downstream body with a private address is forwarded but never logged", async () => {
    await fc.assert(
      fc.asyncProperty(secrets, async (s) => {
        lines.length = 0;
        audit.events.length = 0;
        downstreamAddress = s.address;

        const res = await fetch(
          `${gatewayUrl}/api/v1/reservations/abc/pickup-details?email=${encodeURIComponent(s.email)}&token=${s.token}`,
          {
            headers: {
              authorization: `Bearer ${ngoToken}`,
              "x-contact-phone": s.phone.replace("+", "%2B"),
            },
          },
        );
        assert.equal(res.status, 200);
        assert.match(res.headers.get("cache-control") ?? "", /no-store/);
        assert.ok((await res.text()).includes(s.address));
        assert.ok(
          lines.some((l) => l.includes("Request forwarded")),
          "expected the forwarded-request log line",
        );
        assertClean(s);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
