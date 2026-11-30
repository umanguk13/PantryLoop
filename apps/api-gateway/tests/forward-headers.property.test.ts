/**
 * Property 11: Forwarded headers are server-derived or unchanged, as classified.
 * For arbitrary inbound values (any casing) of trusted-context header names, the forwarded
 * headers equal the gateway-derived values and never the client values when they differ. For any
 * value of Idempotency-Key, Accept-Language and a valid x-correlation-id, the forwarded value
 * equals the inbound value.
 *
 * **Validates: Requirements 18, 34**
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import fc from "fast-check";
import { createApp } from "../src/app.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import {
  buildForwardHeaders,
  isTrustedContextHeader,
} from "../src/middleware/downstream-proxy.ts";
import { createObservability } from "../src/observability/observability.ts";

const NUM_RUNS = 100;

/** Printable ASCII without surrounding whitespace: a valid, round-trippable header value. */
const headerValue = fc.stringMatching(/^[!-~]{1,40}$/);
const correlationId = fc.stringMatching(/^[A-Za-z0-9._-]{1,64}$/);

/** Random upper/lower casing of a header name. */
const anyCase = (name: string): fc.Arbitrary<string> =>
  fc
    .array(fc.boolean(), { minLength: name.length, maxLength: name.length })
    .map((flags) =>
      [...name]
        .map((c, i) => (flags[i] === true ? c.toUpperCase() : c.toLowerCase()))
        .join(""),
    );

const TRUSTED_NAMES = [
  "x-user-id",
  "x-active-organization-id",
  "x-user-roles",
  "x-organization-id",
  "x-service-identity",
  "x-internal-token",
  "x-forwarded-user",
  "x-remote-user",
  "x-user-email",
  "x-auth-token",
] as const;
/** Names the gateway reads itself from the client (org selection is validated), so not used end to end. */
const E2E_NAMES = TRUSTED_NAMES.filter((n) => n !== "x-active-organization-id");

const trustedInbound = (
  names: readonly string[],
): fc.Arbitrary<[string, string][]> =>
  fc.array(fc.tuple(fc.constantFrom(...names).chain(anyCase), headerValue), {
    maxLength: 10,
  });

const ctx = fc.record({
  userId: fc.stringMatching(/^user-[a-z0-9]{1,12}$/),
  activeOrganizationId: fc.option(fc.stringMatching(/^org-[a-z0-9]{1,8}$/), {
    nil: undefined,
  }),
  roles: fc.array(
    fc.constantFrom("NGO_ADMIN", "NGO_STAFF", "DONOR_ADMIN", "PLATFORM_ADMIN"),
    { maxLength: 3 },
  ),
});

describe("Property 11: forwarded trusted headers are server-derived (buildForwardHeaders)", () => {
  test("trusted headers equal context-derived values, never client values", () => {
    fc.assert(
      fc.property(
        trustedInbound(TRUSTED_NAMES),
        fc.option(ctx, { nil: undefined }),
        correlationId,
        (pairs, context, cid) => {
          const inbound: Record<string, string> = {};
          for (const [name, value] of pairs) inbound[name] = value;
          const headers = buildForwardHeaders({
            inbound,
            context,
            correlationId: cid,
          });
          const expected: Record<string, string | null> = {
            "x-user-id": context?.userId ?? null,
            "x-active-organization-id":
              context === undefined
                ? null
                : (context.activeOrganizationId ?? null),
            "x-user-roles":
              context === undefined ? null : context.roles.join(","),
          };
          for (const [name, want] of Object.entries(expected)) {
            assert.equal(headers.get(name), want, name);
          }
          // Every other trusted-context name is absent.
          for (const [name] of headers.entries()) {
            if (isTrustedContextHeader(name)) {
              assert.ok(name in expected, `unexpected trusted header ${name}`);
            }
          }
          // A differing client value never survives.
          // Whatever the client sent, the forwarded value is the derived one.
          for (const [name] of pairs) {
            assert.equal(
              headers.get(name),
              expected[name.toLowerCase()] ?? null,
            );
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  test("Idempotency-Key and Accept-Language pass unchanged in any casing; correlation ID is the gateway's", () => {
    fc.assert(
      fc.property(
        headerValue,
        headerValue,
        anyCase("idempotency-key"),
        anyCase("accept-language"),
        correlationId,
        fc.option(ctx, { nil: undefined }),
        (key, lang, keyName, langName, cid, context) => {
          const headers = buildForwardHeaders({
            inbound: { [keyName]: key, [langName]: lang },
            context,
            correlationId: cid,
          });
          assert.equal(headers.get("idempotency-key"), key);
          assert.equal(headers.get("accept-language"), lang);
          assert.equal(headers.get("x-correlation-id"), cid);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("Property 11 end to end through the gateway and a local stub", () => {
  let stub: Server;
  let gateway: Server;
  let gatewayUrl: string;
  let token: string;
  let lastHeaders: IncomingHttpHeaders = {};
  const userId = "00000000-0000-4000-8000-0000000000bb";
  const orgId = "org-1";
  const PATH = "/api/v1/organizations/ping";

  before(async () => {
    stub = createServer((req, res) => {
      lastHeaders = req.headers;
      res.setHeader("content-type", "application/json");
      res.end('{"ok":true}');
    });
    await new Promise<void>((r) => stub.listen(0, "127.0.0.1", () => r()));
    const stubPort = (stub.address() as AddressInfo).port;
    const config = loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "api-gateway",
      PORT: "3000",
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      ORGANIZATION_SERVICE_URL: `http://127.0.0.1:${stubPort}`,
    });
    const logger = createLogger({
      service: "api-gateway",
      level: "silent",
      write: () => undefined,
    });
    const authProvider = await TestAuthProvider.create();
    token = await authProvider.issueToken({ sub: userId });
    const client = new StubOrganizationServiceClient();
    client.setSnapshot(userId, {
      accountStatus: "ACTIVE",
      platformRoles: [],
      memberships: [
        {
          organizationId: orgId,
          organizationType: "DONOR",
          role: "DONOR_ADMIN",
          organizationStatus: "VERIFIED",
        },
      ],
    });
    const app = createApp({
      config,
      logger,
      metrics: createObservability(config).metrics,
      checks: [],
      isShuttingDown: () => false,
      authProvider,
      organizationServiceClient: client,
    });
    gateway = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    gatewayUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  });

  after(async () => {
    for (const s of [gateway, stub]) {
      s.closeAllConnections();
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  test("the downstream sees gateway-derived trusted headers and unchanged pass-through headers", async () => {
    await fc.assert(
      fc.asyncProperty(
        trustedInbound(E2E_NAMES),
        headerValue,
        headerValue,
        correlationId,
        async (pairs, key, lang, cid) => {
          const inbound = new Headers();
          for (const [name, value] of pairs) inbound.set(name, value);
          inbound.set("authorization", `Bearer ${token}`);
          inbound.set("idempotency-key", key);
          inbound.set("accept-language", lang);
          inbound.set("x-correlation-id", cid);
          lastHeaders = {};
          const res = await fetch(`${gatewayUrl}${PATH}`, { headers: inbound });
          assert.equal(res.status, 200);
          assert.equal(lastHeaders["x-user-id"], userId);
          assert.equal(lastHeaders["x-active-organization-id"], orgId);
          assert.equal(lastHeaders["x-user-roles"], "DONOR_ADMIN");
          assert.equal(lastHeaders["idempotency-key"], key);
          assert.equal(lastHeaders["accept-language"], lang);
          assert.equal(lastHeaders["x-correlation-id"], cid);
          for (const name of Object.keys(lastHeaders)) {
            if (
              isTrustedContextHeader(name) &&
              ![
                "x-user-id",
                "x-active-organization-id",
                "x-user-roles",
              ].includes(name)
            ) {
              assert.fail(`client-supplied header reached downstream: ${name}`);
            }
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
