/**
 * PL-002 tasks 29.1 and 29.2 (R66, R18, R68, A42, A43, design A1.D13): negative security suite.
 *
 * Every case runs the real createApp with the Amendment A1 middleware order (task 28), a
 * TestAuthProvider and one recording stub that stands in for every downstream service.
 * Cases already covered end to end elsewhere are not repeated here:
 * - A40 and A41 (alg confusion, `alg: none`, `jku`/`x5u`/`jwk`, `kid` flood): a1-acceptance-26.
 * - Oversize upload on override and default routes, downstream 429 with `Retry-After`,
 *   downstream 500 with HTML: a1-acceptance-23.
 * This file adds forged trusted headers on every registry route (A42), `X-Forwarded-For`
 * spoofing against the sensitive limit (A43), path-spelling bypass of the policy and of
 * `/internal`, and CORS reflection of unlisted and `null` origins.
 */
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import { ROUTE_REGISTRY } from "../src/authorization/route-registry.ts";
import type { RouteEntry } from "../src/authorization/route-registry.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import type { MembershipSnapshot } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

const ALLOWED_ORIGIN = "https://app.pantryloop.test";

interface Caller {
  readonly name: string;
  readonly userId: string;
  readonly snapshot: MembershipSnapshot;
  /** Header value the Gateway must forward as X-Active-Organization-Id, or undefined. */
  readonly expectedOrg: string | undefined;
  readonly expectedRoles: string;
}

const member = (
  organizationId: string,
  organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER",
  role: string,
) => ({
  organizationId,
  organizationType,
  role,
  organizationStatus: "VERIFIED",
});

const CALLERS: readonly Caller[] = [
  {
    name: "donor admin",
    userId: "00000000-0000-4000-8000-00000000d001",
    snapshot: {
      accountStatus: "ACTIVE",
      platformRoles: [],
      memberships: [member("org-donor-1", "DONOR", "DONOR_ADMIN")],
    } as MembershipSnapshot,
    expectedOrg: "org-donor-1",
    expectedRoles: "DONOR_ADMIN",
  },
  {
    name: "ngo admin",
    userId: "00000000-0000-4000-8000-00000000d002",
    snapshot: {
      accountStatus: "ACTIVE",
      platformRoles: [],
      memberships: [member("org-ngo-1", "NGO", "NGO_ADMIN")],
    } as MembershipSnapshot,
    expectedOrg: "org-ngo-1",
    expectedRoles: "NGO_ADMIN",
  },
  {
    name: "delivery admin",
    userId: "00000000-0000-4000-8000-00000000d003",
    snapshot: {
      accountStatus: "ACTIVE",
      platformRoles: [],
      memberships: [
        member("org-delivery-1", "DELIVERY_PARTNER", "DELIVERY_ADMIN"),
      ],
    } as MembershipSnapshot,
    expectedOrg: "org-delivery-1",
    expectedRoles: "DELIVERY_ADMIN",
  },
  {
    // R68: a platform-only caller has no membership, so no active organization is forwarded.
    name: "platform-only admin",
    userId: "00000000-0000-4000-8000-00000000d004",
    snapshot: {
      accountStatus: "ACTIVE",
      platformRoles: ["PLATFORM_ADMIN"],
      memberships: [],
    } as MembershipSnapshot,
    expectedOrg: undefined,
    expectedRoles: "PLATFORM_ADMIN",
  },
];

/** Every trusted-context header name the Gateway strips, plus look-alikes of both families. */
// Every forged value is unique and appears in no real context value.
const FORGED_HEADERS: Readonly<Record<string, string>> = {
  "x-user-id": "forged-value-user-id",
  "x-user-roles": "FORGED_VALUE_ROLE",
  "x-organization-id": "forged-value-org",
  "x-service-identity": "forged-value-service",
  "x-internal-token": "forged-value-internal",
  "x-forwarded-user": "forged-value-fwd-user",
  "x-remote-user": "forged-value-remote-user",
  "x-user-email": "forged-value@example.test",
  "x-auth-user": "forged-value-auth-user",
  "x-auth-request-user": "forged-value-auth-request-user",
};

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

interface Harness {
  readonly url: string;
  readonly seen: Seen[];
  readonly tokens: ReadonlyMap<string, string>;
  readonly close: () => Promise<void>;
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function startHarness(
  env: Record<string, string> = {},
): Promise<Harness> {
  const seen: Seen[] = [];
  const downstream = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  const downstreamUrl = await listen(downstream);
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    CORS_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    ORGANIZATION_SERVICE_URL: downstreamUrl,
    DONATION_SERVICE_URL: downstreamUrl,
    MATCHING_SERVICE_URL: downstreamUrl,
    RESERVATION_SERVICE_URL: downstreamUrl,
    FULFILLMENT_SERVICE_URL: downstreamUrl,
    NOTIFICATION_SERVICE_URL: downstreamUrl,
    IMPACT_SERVICE_URL: downstreamUrl,
    AI_INTELLIGENCE_SERVICE_URL: downstreamUrl,
    ...env,
  });
  const logger = createLogger({
    service: "api-gateway",
    level: "silent",
    write: () => undefined,
  });
  const { metrics } = createObservability(config);
  const provider = await TestAuthProvider.create();
  const client = new StubOrganizationServiceClient();
  const tokens = new Map<string, string>();
  for (const caller of CALLERS) {
    client.setSnapshot(caller.userId, caller.snapshot);
    tokens.set(caller.name, await provider.issueToken({ sub: caller.userId }));
  }
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    authProvider: provider,
    organizationServiceClient: client,
  });
  const gateway = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => gateway.once("listening", resolve));
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  return {
    url,
    seen,
    tokens,
    close: async () => {
      await closeServer(gateway);
      await closeServer(downstream);
    },
  };
}

/** GET with the request target sent byte for byte (no client-side URL normalization). */
function rawGet(
  base: string,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname, port, path, method: "GET", headers },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** A concrete request path for a registry pattern: `{x}` and `**` become literal segments. */
function concretePath(pattern: string): string {
  return pattern
    .split("/")
    .map((s) => (s === "**" ? "probe" : /^\{[a-zA-Z]+\}$/.test(s) ? "p1" : s))
    .join("/");
}

function methodOf(entry: RouteEntry): string {
  return entry.methods === "ALL" ? "GET" : (entry.methods[0] ?? "GET");
}

function bodyFor(
  entry: RouteEntry,
  method: string,
): { body?: string; headers: Record<string, string> } {
  if (!["POST", "PUT", "PATCH"].includes(method)) return { headers: {} };
  if (entry.bodyClass === "default") {
    return { body: "{}", headers: { "content-type": "application/json" } };
  }
  return {
    body: "probe-bytes",
    headers: { "content-type": "application/octet-stream" },
  };
}

describe("A42: forged trusted-context headers on every registry route (task 29.2)", () => {
  let h: Harness;
  before(async () => {
    h = await startHarness();
  });
  after(async () => {
    await h.close();
  });

  const proxied = ROUTE_REGISTRY.filter((e) => e.owner !== "gateway");

  test("the registry has proxied entries to check", () => {
    assert.ok(proxied.length > 30, `only ${proxied.length} proxied entries`);
  });

  for (const entry of proxied) {
    const method = methodOf(entry);
    const path = concretePath(entry.pattern);
    test(`${entry.id} ${method} ${entry.pattern} forwards only Gateway-derived context`, async () => {
      let forwarded = 0;
      for (const caller of CALLERS) {
        const before = h.seen.length;
        const { body, headers } = bodyFor(entry, method);
        const res = await fetch(`${h.url}${path}`, {
          method,
          headers: {
            ...FORGED_HEADERS,
            ...headers,
            authorization: `Bearer ${h.tokens.get(caller.name) ?? ""}`,
          },
          ...(body === undefined ? {} : { body }),
        });
        await res.arrayBuffer();
        if (h.seen.length === before) {
          // Not allowed for this caller: the Gateway refused and forwarded nothing.
          assert.ok(
            res.status === 403 || res.status === 404,
            `${caller.name}: unexpected ${res.status} without forwarding`,
          );
          continue;
        }
        assert.equal(res.status, 200, `${caller.name}: status`);
        forwarded += 1;
        const got = h.seen.at(-1)?.headers ?? {};
        assert.equal(
          got["x-user-id"],
          caller.userId,
          `${caller.name}: x-user-id`,
        );
        assert.equal(
          got["x-user-roles"],
          caller.expectedRoles,
          `${caller.name}: x-user-roles`,
        );
        assert.equal(
          got["x-active-organization-id"],
          caller.expectedOrg,
          `${caller.name}: x-active-organization-id`,
        );
        for (const name of Object.keys(FORGED_HEADERS)) {
          if (name === "x-user-id" || name === "x-user-roles") continue;
          assert.equal(got[name], undefined, `${caller.name}: ${name} leaked`);
        }
        for (const value of Object.values(FORGED_HEADERS)) {
          assert.ok(
            !Object.values(got).some((v) => String(v).includes(value)),
            `${caller.name}: forged value ${value} reached downstream`,
          );
        }
      }
      assert.ok(forwarded > 0, "no caller reached the downstream service");
    });
  }

  test("a forged X-Active-Organization-Id outside the caller's memberships is refused and not forwarded", async () => {
    for (const caller of CALLERS) {
      const before = h.seen.length;
      const res = await fetch(`${h.url}/api/v1/organizations/p1`, {
        headers: {
          "x-active-organization-id": "forged-org",
          authorization: `Bearer ${h.tokens.get(caller.name) ?? ""}`,
        },
      });
      const body = (await res.json()) as { error?: { code?: string } };
      assert.equal(res.status, 403, caller.name);
      assert.equal(body.error?.code, "FORBIDDEN", caller.name);
      assert.equal(h.seen.length, before, `${caller.name}: forwarded`);
    }
  });
});

describe("path-spelling bypass of the policy and of /internal (task 29.1)", () => {
  let h: Harness;
  before(async () => {
    h = await startHarness();
  });
  after(async () => {
    await h.close();
  });

  // Each spelling must be refused by path normalization before any route or policy runs.
  const cases: readonly (readonly [string, number])[] = [
    ["/internal/v1/organizations/p1", 404],
    ["/api/v1/../internal/v1/organizations/p1", 404],
    ["/api/v1/%2e%2e/internal/v1/organizations/p1", 404],
    ["/api/v1/donations/%2finternal%2fv1", 404],
    ["/api/v1/%69nternal/v1/x", 404],
    ["/api/v1/donations/p1/%2e%2e/%2e%2e/match-policies/x", 400],
    ["/api/v1/donations/p1%2f..%2fmatch-policies", 400],
    ["/api/v1/donations/p1%5cx", 400],
    ["/api/v1//match-policies/x", 400],
    ["/api/v1/donations/%00", 400],
    ["/api/v1/donations/%zz", 400],
    ["/api/v2/donations/p1", 404],
    ["/API/v1/match-policies/x", 404],
  ];

  for (const [path, status] of cases) {
    test(`${path} gets ${status} and nothing is forwarded`, async () => {
      const before = h.seen.length;
      // node:http sends the request target as written. fetch would resolve dot segments first.
      const res = await rawGet(h.url, path, {
        authorization: `Bearer ${h.tokens.get("ngo admin") ?? ""}`,
      });
      const body = JSON.parse(res.body) as { error?: { code?: string } };
      assert.equal(res.status, status);
      assert.equal(
        body.error?.code,
        status === 400 ? "BAD_REQUEST" : "NOT_FOUND",
      );
      assert.equal(h.seen.length, before, "request reached a downstream");
    });
  }

  test("an encoded unreserved spelling resolves to the same entry and the same policy", async () => {
    // `%64onations` decodes to `donations`. A platform-only caller is outside RT-10's roles.
    for (const path of ["/api/v1/donations/p1", "/api/v1/%64onations/p1"]) {
      const before = h.seen.length;
      const res = await fetch(`${h.url}${path}`, {
        headers: {
          authorization: `Bearer ${h.tokens.get("delivery admin") ?? ""}`,
        },
      });
      await res.arrayBuffer();
      assert.equal(res.status, 403, path);
      assert.equal(h.seen.length, before, path);
    }
    const res = await fetch(`${h.url}/api/v1/%64onations/p1`, {
      headers: { authorization: `Bearer ${h.tokens.get("donor admin") ?? ""}` },
    });
    await res.arrayBuffer();
    assert.equal(res.status, 200);
    assert.equal(h.seen.at(-1)?.url, "/api/v1/donations/p1");
  });
});

describe("CORS reflection (task 29.1)", () => {
  let h: Harness;
  before(async () => {
    h = await startHarness();
  });
  after(async () => {
    await h.close();
  });

  for (const origin of [
    "null",
    "https://evil.example.test",
    `${ALLOWED_ORIGIN}.evil.test`,
  ]) {
    test(`origin ${origin} is never reflected, on a request and on a preflight`, async () => {
      const simple = await fetch(`${h.url}/api/v1/me`, {
        headers: {
          origin,
          authorization: `Bearer ${h.tokens.get("ngo admin") ?? ""}`,
        },
      });
      await simple.arrayBuffer();
      assert.equal(simple.headers.get("access-control-allow-origin"), null);
      assert.equal(
        simple.headers.get("access-control-allow-credentials"),
        null,
      );
      const preflight = await fetch(`${h.url}/api/v1/donations`, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": "POST",
          "access-control-request-headers": "authorization,content-type",
        },
      });
      await preflight.arrayBuffer();
      assert.equal(preflight.headers.get("access-control-allow-origin"), null);
    });
  }

  test("the allowed origin is reflected exactly", async () => {
    const res = await fetch(`${h.url}/api/v1/me`, {
      headers: {
        origin: ALLOWED_ORIGIN,
        authorization: `Bearer ${h.tokens.get("ngo admin") ?? ""}`,
      },
    });
    await res.arrayBuffer();
    assert.equal(
      res.headers.get("access-control-allow-origin"),
      ALLOWED_ORIGIN,
    );
  });
});

describe("A43: X-Forwarded-For spoofing against the sensitive limit (task 29.1)", () => {
  // Test-only limits. No product value is implied (OD-6).
  const MAX = 2;

  async function hitSensitive(
    h: Harness,
    xff: string | undefined,
  ): Promise<number> {
    const res = await fetch(`${h.url}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ALLOWED_ORIGIN,
        ...(xff === undefined ? {} : { "x-forwarded-for": xff }),
      },
      body: "{}",
    });
    await res.arrayBuffer();
    return res.status;
  }

  test("with zero trusted hops a rotating forged list never resets the counter", async () => {
    const h = await startHarness({
      RATE_LIMIT_SENSITIVE_WINDOW_SECONDS: "3600",
      RATE_LIMIT_SENSITIVE_MAX: String(MAX),
      TRUSTED_PROXY_HOPS: "0",
    });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < MAX + 3; i += 1) {
        statuses.push(await hitSensitive(h, `203.0.113.${i}, 198.51.100.${i}`));
      }
      assert.ok(
        statuses.slice(0, MAX).every((s) => s !== 429),
        `under the limit: ${statuses.join(",")}`,
      );
      assert.ok(
        statuses.slice(MAX).every((s) => s === 429),
        `over the limit: ${statuses.join(",")}`,
      );
    } finally {
      await h.close();
    }
  });

  test("with one trusted hop, entries left of the hop position are ignored", async () => {
    const h = await startHarness({
      RATE_LIMIT_SENSITIVE_WINDOW_SECONDS: "3600",
      RATE_LIMIT_SENSITIVE_MAX: String(MAX),
      TRUSTED_PROXY_HOPS: "1",
    });
    try {
      // The client prepends forged entries. The address at hop position 1 stays the same.
      const statuses: number[] = [];
      for (let i = 0; i < MAX + 2; i += 1) {
        statuses.push(
          await hitSensitive(h, `10.9.${i}.1, 172.16.${i}.1, 192.0.2.10`),
        );
      }
      assert.ok(
        statuses.slice(MAX).every((s) => s === 429),
        statuses.join(","),
      );
      // A different address at the hop position is a different caller.
      assert.notEqual(await hitSensitive(h, "10.9.0.1, 192.0.2.99"), 429);
    } finally {
      await h.close();
    }
  });
});
