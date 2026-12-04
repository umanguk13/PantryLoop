/**
 * PL-002 task 27.3 (R63, N3, A12): content of every gateway log line.
 *
 * One gateway runs with a capturing logger and the default `LogAuditPublisher`, so the access
 * log, the shared error handler, the audit emitter and publisher, the downstream proxy and the
 * auth routes all write to the same sink. Requests carry a token, a password, an address, a
 * phone number, an email, a cursor query value and an expanded path parameter. None of those
 * values may appear in any line, and the required fields must be present.
 *
 * Assumption: `LogAuditPublisher` stands in for the log-visible part of the audit path. The
 * broker publisher's own log content is covered by audit-publisher.test.ts.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import type { AuditPublisher } from "../src/audit/audit-emitter.ts";
import { FakeSupabaseAuthClient } from "../src/auth/supabase-auth-client.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const NGO = "00000000-0000-4000-8000-0000000000a2";
const EMAIL = "leak.probe@example.test";
const PASSWORD = "Pw-Probe-Secret-4471";
const PHONE = "+919812345678";
const ADDRESS = "42 Probe Lane, Navrangpura, Ahmedabad";
const PARAM = "PARAM-VALUE-5521";
const CURSOR = "CURSOR-VALUE-8830";
const PROBE_PATH = "secret-probe-path-77ab";

const REQUIRED_FIELDS = ["level", "time", "service", "msg"] as const;
/** Lines written while a request is in flight carry the correlation ID. */
const REQUEST_SCOPED = [
  "http.access",
  "Request failed",
  "Request forwarded",
  "audit.event",
  "audit.publish_failed",
];

interface Run {
  readonly lines: Record<string, unknown>[];
  readonly raw: string;
  readonly secrets: string[];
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

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 40));

async function runScenario(options: {
  auditPublisher?: AuditPublisher;
  traffic: (ctx: {
    url: string;
    adminToken: string;
    ngoToken: string;
    secrets: string[];
  }) => Promise<void>;
}): Promise<Run> {
  const written: string[] = [];
  const downstream = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const downstreamUrl = await listen(downstream);
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    DONATION_SERVICE_URL: downstreamUrl,
  });
  const { metrics } = createObservability(config);
  const logger = createLogger({
    service: "api-gateway",
    write: (line) => written.push(line),
  });
  const authProvider = await TestAuthProvider.create();
  const adminToken = await authProvider.issueToken({ sub: ADMIN });
  const ngoToken = await authProvider.issueToken({ sub: NGO });
  const client = new StubOrganizationServiceClient();
  client.setSnapshot(ADMIN, {
    accountStatus: "ACTIVE",
    platformRoles: ["PLATFORM_ADMIN"],
    memberships: [],
  });
  client.setSnapshot(NGO, {
    accountStatus: "ACTIVE",
    platformRoles: [],
    memberships: [
      {
        organizationId: "org-ngo-1",
        organizationType: "NGO",
        role: "NGO_STAFF",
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
    organizationServiceClient: client,
    supabaseAuthClient: new FakeSupabaseAuthClient({
      users: { [EMAIL]: PASSWORD },
    }),
    ...(options.auditPublisher === undefined
      ? {}
      : { auditPublisher: options.auditPublisher }),
  });
  const gateway = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => gateway.once("listening", resolve));
  const secrets = [adminToken, ngoToken];
  try {
    const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    await options.traffic({ url, adminToken, ngoToken, secrets });
    await settle();
  } finally {
    await closeServer(gateway);
    await closeServer(downstream);
  }
  return {
    lines: written.map((l) => JSON.parse(l) as Record<string, unknown>),
    raw: written.join("\n"),
    secrets,
  };
}

const PRIVATE_BODY = JSON.stringify({
  address: ADDRESS,
  phone: PHONE,
  email: EMAIL,
  password: PASSWORD,
});

async function mixedTraffic(ctx: {
  url: string;
  adminToken: string;
  ngoToken: string;
  secrets: string[];
}): Promise<void> {
  const { url, adminToken, ngoToken } = ctx;
  const json = { "content-type": "application/json" };
  // Admin, proxied: access log, audit ADMIN_ACTION, "Request forwarded".
  await fetch(`${url}/api/v1/donations/${PARAM}?cursor=${CURSOR}`, {
    headers: { authorization: `Bearer ${adminToken}` },
  });
  // Admin POST with a private body: the body must never be logged.
  await fetch(`${url}/api/v1/donations?cursor=${CURSOR}`, {
    method: "POST",
    headers: { ...json, authorization: `Bearer ${adminToken}` },
    body: PRIVATE_BODY,
  });
  // Authorization denial: access log and shared error handler.
  await fetch(`${url}/api/v1/organizations/${PARAM}?cursor=${CURSOR}`, {
    headers: { authorization: `Bearer ${ngoToken}` },
  });
  // Sensitive route 401 with a garbage token: audit AUTH_FAILURE_SENSITIVE_ROUTE.
  await fetch(
    `${url}/api/v1/ai/suggest?email=${encodeURIComponent(EMAIL)}&cursor=${CURSOR}`,
    { headers: { authorization: "Bearer garbage.token.value" } },
  );
  // Unmatched probe path with query, address and phone in the URL.
  await fetch(
    `${url}/api/v1/${PROBE_PATH}/${PARAM}?cursor=${CURSOR}&phone=${encodeURIComponent(PHONE)}&addr=${encodeURIComponent(ADDRESS)}`,
    { headers: { authorization: `Bearer ${adminToken}` } },
  );
  // Auth routes: failed and successful sign-in carry email and password in the body.
  await fetch(`${url}/api/v1/auth/session`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ email: EMAIL, password: "wrong-password-9917" }),
  });
  const signIn = await fetch(`${url}/api/v1/auth/session`, {
    method: "POST",
    headers: { ...json, "x-client-platform": "electron" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const session = (await signIn.json()) as Record<string, unknown>;
  for (const key of ["accessToken", "refreshToken"]) {
    const value = session[key];
    if (typeof value === "string") ctx.secrets.push(value);
  }
  await fetch(`${url}/api/v1/auth/refresh`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ refreshToken: session["refreshToken"] }),
  });
}

function assertNoLeaks(run: Run): void {
  const forbidden = [
    PARAM,
    CURSOR,
    PROBE_PATH,
    PASSWORD,
    "wrong-password-9917",
    PHONE,
    ADDRESS,
    "Navrangpura",
    EMAIL,
    "garbage.token.value",
    "Bearer ",
    ...run.secrets,
  ];
  for (const value of forbidden) {
    assert.ok(
      !run.raw.includes(value),
      `a log line contains ${value.slice(0, 24)}`,
    );
  }
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}/.test(run.raw), "a JWT-like value leaked");
  assert.ok(!/[?&]cursor=/.test(run.raw), "a query string leaked");
  assert.ok(!run.raw.includes("?"), "a log line contains a query separator");
}

describe("gateway log content (R63, N3, A12)", () => {
  test("no token, password, address, phone, email, query value or path parameter reaches any log line", async () => {
    const run = await runScenario({ traffic: mixedTraffic });
    assert.ok(run.secrets.length >= 4, "expected session tokens to be tracked");
    assertNoLeaks(run);
    const messages = new Set(run.lines.map((l) => l["msg"]));
    // The scenario must exercise each log producer, or the test proves nothing.
    for (const msg of [
      "http.access",
      "Request failed",
      "Request forwarded",
      "audit.event",
    ]) {
      assert.ok(messages.has(msg), `scenario produced no "${msg}" line`);
    }
  });

  test("every line is JSON with level, time, service and msg, and request-scoped lines carry the correlation ID", async () => {
    const run = await runScenario({ traffic: mixedTraffic });
    assert.ok(run.lines.length > 0);
    for (const line of run.lines) {
      for (const field of REQUIRED_FIELDS) {
        assert.equal(
          typeof line[field],
          "string",
          `${String(line["msg"])} lacks ${field}`,
        );
      }
      assert.equal(line["service"], "api-gateway");
      if (REQUEST_SCOPED.includes(String(line["msg"]))) {
        assert.equal(
          typeof line["correlationId"],
          "string",
          `${String(line["msg"])} lacks correlationId`,
        );
      }
    }
    const access = run.lines.filter((l) => l["msg"] === "http.access");
    assert.ok(access.length >= 8);
    for (const line of access) {
      for (const field of [
        "method",
        "routeId",
        "status",
        "durationMs",
        "correlationId",
      ]) {
        assert.notEqual(line[field], undefined, `access line lacks ${field}`);
      }
    }
    const decided = access.filter((l) => l["outcome"] !== undefined);
    assert.ok(decided.length > 0);
    for (const line of decided) {
      for (const field of ["accessMode", "outcome", "reasonCode"]) {
        assert.equal(typeof line[field], "string", field);
      }
    }
  });

  test("path-bearing fields hold route templates or the UNMATCHED marker, never expanded parameters", async () => {
    const run = await runScenario({ traffic: mixedTraffic });
    const pathFields: string[] = [];
    for (const line of run.lines) {
      if (typeof line["pathTemplate"] === "string")
        pathFields.push(line["pathTemplate"]);
      if (
        (line["msg"] === "Request failed" ||
          line["msg"] === "Request forwarded") &&
        typeof line["path"] === "string"
      ) {
        pathFields.push(line["path"]);
      }
      const audit = line["audit"] as
        { payload?: { path?: unknown } } | undefined;
      if (typeof audit?.payload?.path === "string")
        pathFields.push(audit.payload.path);
    }
    assert.ok(pathFields.length >= 8, "expected path-bearing fields");
    for (const value of pathFields) {
      assert.ok(
        value === "UNMATCHED" || value.startsWith("/api/v1/"),
        `unexpected path field ${value}`,
      );
      assert.ok(!value.includes(PARAM), value);
    }
    // The donation request had a path parameter. Its template is a pattern, not the value.
    assert.ok(
      pathFields.some((v) => v.startsWith("/api/v1/donations")),
      "expected a donations route template",
    );
  });

  test("the audit event for an admin request records the route template and the verified actor only", async () => {
    const run = await runScenario({ traffic: mixedTraffic });
    const events = run.lines
      .filter((l) => l["msg"] === "audit.event")
      .map((l) => (l["audit"] as { payload: Record<string, unknown> }).payload);
    const adminEvent = events.find((p) => p["action"] === "ADMIN_ACTION");
    assert.ok(adminEvent);
    assert.equal(adminEvent["actorUserId"], ADMIN);
    assert.equal(adminEvent["outcome"], "ALLOWED");
    assert.equal(typeof adminEvent["correlationId"], "string");
    assert.equal(typeof adminEvent["method"], "string");
    const failure = events.find(
      (p) => p["action"] === "AUTH_FAILURE_SENSITIVE_ROUTE",
    );
    assert.ok(failure);
    assert.equal(failure["actorUserId"], null);
    assert.equal(failure["reasonCode"], "UNAUTHENTICATED");
  });

  test("a failing audit publisher logs only the error class, with no event content", async () => {
    const throwing: AuditPublisher = {
      publish: () => {
        throw new Error(`broker said ${EMAIL} ${ADDRESS} ${PARAM}`);
      },
    };
    const rejecting: AuditPublisher = {
      publish: () =>
        Promise.reject(new Error(`rejected ${PHONE} ${PASSWORD} ${PARAM}`)),
    };
    for (const auditPublisher of [throwing, rejecting]) {
      const run = await runScenario({ auditPublisher, traffic: mixedTraffic });
      const failures = run.lines.filter(
        (l) => l["msg"] === "audit.publish_failed",
      );
      assert.ok(failures.length > 0, "expected audit.publish_failed lines");
      for (const line of failures) {
        assert.equal(line["error"], "Error");
        assert.equal(typeof line["correlationId"], "string");
      }
      assertNoLeaks(run);
    }
  });
});
