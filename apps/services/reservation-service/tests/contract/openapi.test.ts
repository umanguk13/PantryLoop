import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  InMemoryServiceIdentityVerifier,
  loadConfig,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "yaml";
import { createApp } from "../../src/app.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { buildDependencyChecks } from "../../src/observability/dependency-checks.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { createReservationRouters } from "../../src/modules/reservation/presentation/create-reservation-routers.ts";
import {
  createInternalAuth,
  INTERNAL_SCOPES,
} from "../../src/modules/reservation/presentation/middleware/internal-auth.middleware.ts";

// PL-007 task 15.2, API-005, API-006. Two checks against apps/services/reservation-service/openapi.yaml:
//  1. Route parity: the complete app, built with the production createApp mount path and all route
//     factories, exposes exactly the routes the document lists, in both directions.
//  2. Response contract: every operation is called once through its real router, with stub use cases that
//     return well-formed bodies, and each response (status, headers, body) validates against the document.
// Dependencies are stubbed here so every operation can be exercised without external services or a database.
// Persistence behavior is covered by the integration tests.

type Json = Record<string, unknown>;
interface Doc {
  paths: Record<string, Record<string, Json>>;
  components: Json;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const doc = parse(readFileSync(resolve(root, "openapi.yaml"), "utf8")) as Doc;
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

interface Operation {
  readonly id: string;
  readonly method: string;
  readonly template: string;
  readonly matcher: RegExp;
  readonly literalSegments: number;
  readonly responses: Record<string, Json>;
  readonly security: readonly unknown[] | undefined;
}

const normalise = (path: string): string =>
  path.replace(/\{[^}]+\}/g, "{}").replace(/:[A-Za-z][A-Za-z0-9]*/g, "{}");

const operations: Operation[] = [];
for (const [template, item] of Object.entries(doc.paths)) {
  for (const method of METHODS) {
    const op = item[method] as Json | undefined;
    if (op === undefined) continue;
    const segments = template.split("/");
    operations.push({
      id: op["operationId"] as string,
      method: method.toUpperCase(),
      template,
      matcher: new RegExp(
        `^${segments.map((s) => (/^\{[^}]+\}$/.test(s) ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/")}$`,
      ),
      literalSegments: segments.filter((s) => !/^\{[^}]+\}$/.test(s)).length,
      responses: op["responses"] as Record<string, Json>,
      security: op["security"] as readonly unknown[] | undefined,
    });
  }
}

function findOperation(
  method: string,
  pathname: string,
): Operation | undefined {
  return operations
    .filter((o) => o.method === method && o.matcher.test(pathname))
    .sort((a, b) => b.literalSegments - a.literalSegments)[0];
}

// ---------------------------------------------------------------------------
// Fixtures: ids, stub use cases, the router app
// ---------------------------------------------------------------------------

const RES_ID = "33333333-3333-4333-8333-333333333333";
const DONATION = "66666666-6666-4666-8666-666666666666";
const NGO_ORG = "22222222-2222-4222-8222-222222222222";
const DONOR_ORG = "44444444-4444-4444-8444-444444444444";
const ADMIN = "00000000-0000-4000-8000-0000000000c3";
const MEMBER = "00000000-0000-4000-8000-0000000000a1";
const OUTSIDER = "00000000-0000-4000-8000-0000000000d4";
const NOW = 1_000;
const ISO = "2030-01-02T00:00:00.000Z";

const view = (status: string) => ({
  id: RES_ID,
  donationId: DONATION,
  donorOrganizationId: DONOR_ORG,
  ngoOrganizationId: NGO_ORG,
  fulfillmentMode: "DELIVERY_PARTNER",
  status,
  collectionDeadline: ISO,
  version: 2,
  createdAt: ISO,
});
const appealView = (appealStatus: string) => ({
  reservationId: RES_ID,
  appealStatus,
  recordedAt: ISO,
  appealedAt: ISO,
  resolvedAt: null,
});
const asUseCase = <T>(fn: () => T): never =>
  (() => Promise.resolve(fn())) as never;

const scopeDeps = {
  reservations: {
    findParties: (id: string) =>
      Promise.resolve(
        id === RES_ID
          ? {
              reservationId: RES_ID,
              ngoOrganizationId: NGO_ORG,
              donorOrganizationId: DONOR_ORG,
            }
          : null,
      ),
  },
  organizations: {
    checkMembership: (organizationId: string, userId: string) =>
      Promise.resolve({
        active: userId === MEMBER && organizationId === NGO_ORG,
      } as never),
  },
  audit: { record: () => Promise.resolve() },
};

interface Reply {
  readonly status: number;
  readonly text: string;
  readonly json: Json;
  readonly headers: Headers;
}

function buildRouterApp(auth: TestAuthProvider) {
  const authDeps = {
    authProvider: auth,
    accounts: {
      getAccountContext: (userId: string) =>
        Promise.resolve({
          accountStatus: "ACTIVE" as const,
          platformRoles: userId === ADMIN ? ["PLATFORM_ADMIN" as const] : [],
        }),
    },
  };
  const verifier = new InMemoryServiceIdentityVerifier(() => NOW);
  verifier.issue("good", {
    caller: "fulfillment-service",
    audience: "reservation-service",
    scopes: [INTERNAL_SCOPES.readSnapshot],
    expiresAt: 5_000,
  });
  const domainRouters = createReservationRouters({
    auth: authDeps,
    scope: scopeDeps,
    reserve: asUseCase(() => ({ status: 201, body: view("RESERVED") })),
    listReservations: asUseCase(() => ({
      items: [view("RESERVED")],
      nextCursor: null,
    })),
    readReservation: asUseCase(() => view("RESERVED")),
    listNoShowPatterns: asUseCase(() => ({
      items: [{ organizationId: NGO_ORG, noShowCount: 2, lastNoShowAt: ISO }],
      nextCursor: "abc",
    })),
    readStatusHistory: asUseCase(() => ({
      items: [
        {
          fromStatus: null,
          toStatus: "RESERVED",
          actor: MEMBER,
          reason: null,
          occurredAt: ISO,
        },
      ],
      nextCursor: null,
    })),
    accept: asUseCase(() => ({ status: 200, body: view("ACCEPTED") })),
    donorApproval: asUseCase(() => ({
      status: 200,
      body: view("ACCEPTED"),
    })),
    cancel: asUseCase(() => ({ status: 200, body: view("CANCELLED") })),
    noShow: asUseCase(() => ({ status: 200, body: view("NO_SHOW") })),
    submitAppeal: asUseCase(() => ({
      status: 200,
      body: appealView("APPEALED"),
    })),
    resolveAppeal: asUseCase(() => ({
      status: 200,
      body: appealView("UPHELD"),
    })),
    internalAuth: createInternalAuth({ verifier }),
    readActiveReservation: asUseCase(() => ({
      reservationId: RES_ID,
      status: "ACCEPTED",
      ngoOrganizationId: NGO_ORG,
      fulfillmentMode: "DELIVERY_PARTNER",
      aggregateVersion: 2,
    })),
  });
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "reservation-service",
    PORT: "3004",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    METRICS_ENABLED: "true",
  });
  const { logger, metrics } = createObservability(config);
  return createApp({
    config,
    logger,
    metrics,
    checks: buildDependencyChecks(config),
    domainRouters,
    isShuttingDown: () => false,
  });
}

// ---------------------------------------------------------------------------
// 1. Route parity
// ---------------------------------------------------------------------------

interface Layer {
  route?: {
    path: unknown;
    methods?: Record<string, boolean>;
    stack?: Array<{ method?: string }>;
  };
  handle?: { stack?: Layer[] };
}

function mountedRoutes(
  stack: readonly Layer[],
  into: Set<string>,
): Set<string> {
  for (const layer of stack) {
    if (layer.route !== undefined) {
      assert.equal(typeof layer.route.path, "string");
      const methods = new Set<string>();
      for (const [m, on] of Object.entries(layer.route.methods ?? {})) {
        if (on) methods.add(m);
      }
      for (const l of layer.route.stack ?? []) {
        if (l.method !== undefined) methods.add(l.method);
      }
      assert.ok(methods.size > 0, `route ${String(layer.route.path)}`);
      for (const m of methods) {
        assert.notEqual(m, "_all", `route ${String(layer.route.path)}`);
        into.add(`${m.toUpperCase()} ${normalise(String(layer.route.path))}`);
      }
    } else if (Array.isArray(layer.handle?.stack)) {
      mountedRoutes(layer.handle.stack, into);
    }
  }
  return into;
}

const stackOf = (app: unknown): Layer[] =>
  (app as { router: { stack: Layer[] } }).router.stack;

describe("openapi.yaml and the mounted routes", () => {
  const mounted = new Set<string>();
  before(async () => {
    mountedRoutes(
      stackOf(buildRouterApp(await TestAuthProvider.create())),
      mounted,
    );
  });
  const documented = new Set(
    operations.map((o) => `${o.method} ${normalise(o.template)}`),
  );

  test("the document has the full inventory and unique operation ids", () => {
    assert.equal(operations.length, 3 + 12);
    const ids = operations.map((o) => o.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const route of [
      "POST /api/v1/reservations",
      "GET /api/v1/reservations",
      "GET /api/v1/reservations/{}",
      "GET /api/v1/reservations/{}/status-history",
      "GET /api/v1/reservations/no-show-patterns",
      "POST /api/v1/reservations/{}/accept",
      "POST /api/v1/reservations/{}/donor-approval",
      "POST /api/v1/reservations/{}/cancel",
      "POST /api/v1/reservations/{}/no-show",
      "POST /api/v1/reservations/{}/no-show/appeal",
      "POST /api/v1/reservations/{}/no-show/resolve",
      "GET /internal/v1/reservations/{}/active",
    ]) {
      assert.ok(documented.has(route), `missing ${route}`);
    }
  });

  test("every mounted route is documented", () => {
    const missing = [...mounted].filter((r) => !documented.has(r)).sort();
    assert.deepEqual(missing, [], "mounted but not in openapi.yaml");
  });

  test("every documented route is mounted", () => {
    const missing = [...documented].filter((r) => !mounted.has(r)).sort();
    assert.deepEqual(missing, [], "in openapi.yaml but not mounted");
  });
});

// ---------------------------------------------------------------------------
// 2. Response contract
// ---------------------------------------------------------------------------

const ajv = new Ajv2020({ allErrors: true, strict: false, logger: false });
(addFormats as unknown as (instance: Ajv2020) => void)(ajv);

function normalizeNullable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(normalizeNullable);
  if (node === null || typeof node !== "object") return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node as Json)) {
    out[key] = normalizeNullable(value);
  }
  if (out["nullable"] === true && typeof out["type"] === "string") {
    out["type"] = [out["type"], "null"];
  }
  delete out["nullable"];
  return out;
}

const compiled = new Map<string, ValidateFunction>();
function compile(schema: unknown): ValidateFunction {
  const key = JSON.stringify(schema);
  let validate = compiled.get(key);
  if (validate === undefined) {
    validate = ajv.compile({
      ...(normalizeNullable(schema) as Json),
      components: normalizeNullable(doc.components),
    });
    compiled.set(key, validate);
  }
  return validate;
}

function resolveRef(node: unknown): Json {
  let current = node as Json;
  const seen = new Set<string>();
  while (typeof current["$ref"] === "string") {
    const ref = current["$ref"];
    assert.ok(ref.startsWith("#/") && !seen.has(ref), `bad $ref ${ref}`);
    seen.add(ref);
    current = ref
      .slice(2)
      .split("/")
      .reduce<unknown>(
        (value, part) => (value as Json | undefined)?.[part],
        doc,
      ) as Json;
    assert.ok(current !== undefined, `unresolved $ref ${ref}`);
  }
  return current;
}

const errorsOf = (v: ValidateFunction): string =>
  (v.errors ?? [])
    .map((e) => `${e.instancePath || "/"} ${e.message ?? ""}`)
    .join("; ");

const seen = new Map<string, Set<number>>();

function validateReply(method: string, path: string, reply: Reply): void {
  const pathname = path.split("?")[0] ?? path;
  const where = `${method} ${pathname} -> ${reply.status}`;
  const op = findOperation(method, pathname);
  assert.ok(op !== undefined, `${where}: no operation in openapi.yaml`);
  const raw = op.responses[String(reply.status)] ?? op.responses["default"];
  assert.ok(raw !== undefined, `${where}: status not documented for ${op.id}`);
  const response = resolveRef(raw);

  for (const [name, headerRef] of Object.entries(
    (response["headers"] ?? {}) as Json,
  )) {
    const value = reply.headers.get(name);
    assert.ok(
      value !== null,
      `${where}: header ${name} is documented but missing`,
    );
    const validate = compile(resolveRef(headerRef)["schema"]);
    assert.ok(
      validate(value),
      `${where}: header ${name}: ${errorsOf(validate)}`,
    );
  }

  const content = (response["content"] ?? {}) as Record<string, Json>;
  if (content["application/json"] !== undefined) {
    assert.match(reply.headers.get("content-type") ?? "", /application\/json/);
    const validate = compile(content["application/json"]["schema"]);
    assert.ok(
      validate(reply.json),
      `${where}: body: ${errorsOf(validate)}\n${reply.text.slice(0, 400)}`,
    );
  }
  (seen.get(op.id) ?? seen.set(op.id, new Set()).get(op.id))?.add(reply.status);
}

const uuid = "11111111-1111-4111-8111-111111111111";

describe("every operation's responses validate against openapi.yaml", () => {
  let server: Server;
  let base = "";
  let auth: TestAuthProvider;

  before(async () => {
    auth = await TestAuthProvider.create();
    server = await new Promise<Server>((res) => {
      const s = buildRouterApp(auth).listen(0, "127.0.0.1", () => res(s));
    });
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((res) => server.close(() => res()));
  });

  async function call(options: {
    method: string;
    path: string;
    as?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  }): Promise<Reply> {
    const headers: Record<string, string> = { ...options.headers };
    if (options.as !== undefined) {
      headers["authorization"] =
        `Bearer ${await auth.issueToken({ sub: options.as })}`;
    } else if (options.token !== undefined) {
      headers["authorization"] = `Bearer ${options.token}`;
    }
    if (options.body !== undefined)
      headers["content-type"] = "application/json";
    const res = await fetch(`${base}${options.path}`, {
      method: options.method,
      headers,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
    const text = await res.text();
    const reply: Reply = {
      status: res.status,
      text,
      json: text.length > 0 ? (JSON.parse(text) as Json) : {},
      headers: res.headers,
    };
    validateReply(options.method, options.path, reply);
    return reply;
  }

  const key = { "idempotency-key": "k-1" };
  const r = `/api/v1/reservations/${RES_ID}`;

  test("a success scenario returns a documented, valid 2xx from every public and internal operation", async () => {
    const bodies = {
      reserve: {
        donationId: DONATION,
        organizationId: NGO_ORG,
        fulfillmentMode: "DELIVERY_PARTNER",
      },
    };
    const calls: Array<[string, string, unknown?, Record<string, string>?]> = [
      ["POST", "/api/v1/reservations", bodies.reserve, key],
      [
        "GET",
        `/api/v1/reservations?side=NGO&organizationId=${NGO_ORG}&limit=5`,
      ],
      ["GET", "/api/v1/reservations/no-show-patterns?minCount=2"],
      ["GET", r],
      ["GET", `${r}/status-history?limit=5`],
      ["POST", `${r}/accept`, undefined, key],
      ["POST", `${r}/donor-approval`, { approved: true }],
      ["POST", `${r}/cancel`, { reason: "Changed plans" }],
      ["POST", `${r}/no-show`, { reason: "Nobody came" }],
      ["POST", `${r}/no-show/appeal`, { statement: "We were there" }],
      ["POST", `${r}/no-show/resolve`, { decision: "uphold" }],
    ];
    for (const [method, path, body, headers] of calls) {
      const reply = await call({
        method,
        path,
        as:
          path.includes("no-show-patterns") || path.endsWith("resolve")
            ? ADMIN
            : MEMBER,
        ...(body === undefined ? {} : { body }),
        ...(headers === undefined ? {} : { headers }),
      });
      assert.ok(
        reply.status >= 200 && reply.status < 300,
        `${method} ${path} ${reply.status}`,
      );
      assert.equal(reply.headers.get("cache-control"), "no-store");
    }
    const internal = await call({
      method: "GET",
      path: `/internal/v1/reservations/${DONATION}/active`,
      token: "good",
    });
    assert.equal(internal.status, 200);
    const missing = operations
      .filter(
        (o) =>
          o.template.startsWith("/api/") || o.template.startsWith("/internal/"),
      )
      .filter(
        (o) => ![...(seen.get(o.id) ?? [])].some((s) => s >= 200 && s < 300),
      )
      .map((o) => `${o.method} ${o.template}`);
    assert.deepEqual(
      missing,
      [],
      "operations without a validated 2xx response",
    );
  });

  test("an anonymous request to every protected operation gives a valid 401 envelope", async () => {
    const protectedOps = operations.filter(
      (o) => (o.security ?? []).length > 0,
    );
    assert.equal(protectedOps.length, 12);
    for (const op of protectedOps) {
      const path = op.template.replace(/\{[^}]+\}/g, uuid);
      const reply = await call({ method: op.method, path });
      assert.equal(reply.status, 401, `${op.method} ${path}`);
      assert.equal(typeof reply.json["error"], "object");
    }
  });

  test("validation, not-found and forbidden errors use the documented envelope and stable codes", async () => {
    const code = (reply: Reply): unknown =>
      (reply.json["error"] as Json)["code"];
    const noKey = await call({
      method: "POST",
      path: "/api/v1/reservations",
      as: MEMBER,
      body: {},
    });
    assert.equal(noKey.status, 400);
    assert.equal(code(noKey), "IDEMPOTENCY_KEY_REQUIRED");

    const badBody = await call({
      method: "POST",
      path: "/api/v1/reservations",
      as: MEMBER,
      body: { donationId: DONATION, quantity: 3 },
      headers: key,
    });
    assert.equal(badBody.status, 400);
    assert.equal(code(badBody), "VALIDATION_FAILED");

    const outsider = await call({ method: "GET", path: r, as: OUTSIDER });
    assert.equal(outsider.status, 404);
    assert.equal(code(outsider), "NOT_FOUND");

    const unknown = await call({
      method: "GET",
      path: `/api/v1/reservations/${uuid}`,
      as: ADMIN,
    });
    assert.equal(unknown.status, 404);

    const patterns = await call({
      method: "GET",
      path: "/api/v1/reservations/no-show-patterns",
      as: MEMBER,
    });
    assert.equal(patterns.status, 403);
    assert.equal(code(patterns), "FORBIDDEN");

    const badDecision = await call({
      method: "POST",
      path: `${r}/no-show/resolve`,
      as: ADMIN,
      body: { decision: "maybe" },
    });
    assert.equal(badDecision.status, 400);

    const userOnInternal = await call({
      method: "GET",
      path: `/internal/v1/reservations/${DONATION}/active`,
      token: await auth.issueToken({ sub: MEMBER }),
    });
    assert.equal(userOnInternal.status, 403);
  });

  test("the validator rejects a body that breaks the schema", () => {
    const reply: Reply = {
      status: 200,
      text: "{}",
      json: { ...view("RESERVED"), address: "12 Secret Street" },
      headers: new Headers({
        "content-type": "application/json",
        "x-correlation-id": "abc",
        "cache-control": "no-store",
      }),
    };
    assert.throws(() => validateReply("GET", r, reply), /body/);
  });
});
