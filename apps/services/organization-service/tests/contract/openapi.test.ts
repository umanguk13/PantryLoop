import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "@pantryloop/backend-common";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "yaml";
import { createApp } from "../../src/app.ts";
import { buildOrganizationComposition } from "../../src/composition.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { buildDependencyChecks } from "../../src/observability/dependency-checks.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { SKIP_REASON } from "../integration/db.ts";
import {
  runScenario,
  startContractApp,
  type ContractApp,
  type Reply,
} from "../support/contract-app.ts";

// PL-003 task 14.3, AC-036 (API-006). Two checks against apps/services/organization-service/openapi.yaml:
//  1. Route parity: the routes mounted by the composed Express app (src/app.ts with the real
//     composition) are exactly the routes the document lists, in both directions.
//  2. Response contract: every operation is exercised against the real app and database, and each
//     response (status, headers, body) validates against the document.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const doc = parse(readFileSync(resolve(root, "openapi.yaml"), "utf8")) as Doc;

type Json = Record<string, unknown>;
interface Doc {
  paths: Record<string, Record<string, Json>>;
  components: Json;
}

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

/** Parameter names differ between the document ({organizationId}) and the routers (:id). */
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
      assert.equal(
        typeof layer.route.path,
        "string",
        "route path must be a string",
      );
      const methods = new Set<string>();
      for (const [m, on] of Object.entries(layer.route.methods ?? {})) {
        if (on) methods.add(m);
      }
      for (const l of layer.route.stack ?? []) {
        if (l.method !== undefined) methods.add(l.method);
      }
      assert.ok(
        methods.size > 0,
        `route ${String(layer.route.path)} has no method`,
      );
      for (const m of methods) {
        assert.notEqual(
          m,
          "_all",
          `route ${String(layer.route.path)} handles every method`,
        );
        into.add(`${m.toUpperCase()} ${normalise(String(layer.route.path))}`);
      }
    } else if (Array.isArray(layer.handle?.stack)) {
      mountedRoutes(layer.handle.stack, into);
    }
  }
  return into;
}

describe("openapi.yaml and the mounted routes", () => {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "organization-service",
    PORT: "3001",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    METRICS_ENABLED: "true",
  });
  const { logger, metrics } = createObservability(config);
  const composition = buildOrganizationComposition(config, logger);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: buildDependencyChecks(config),
    isShuttingDown: () => false,
    organization: composition,
  });
  const mounted = mountedRoutes(
    (app as unknown as { router: { stack: Layer[] } }).router.stack,
    new Set<string>(),
  );
  const documented = new Set(
    operations.map((o) => `${o.method} ${normalise(o.template)}`),
  );

  test("the document has operations and unique operation ids", () => {
    assert.ok(operations.length > 50, `got ${operations.length} operations`);
    const ids = operations.map((o) => o.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  test("every mounted route is documented", () => {
    const missing = [...mounted].filter((r) => !documented.has(r)).sort();
    assert.deepEqual(missing, [], "mounted but not in openapi.yaml");
  });

  test("every documented route is mounted", () => {
    const missing = [...documented].filter((r) => !mounted.has(r)).sort();
    assert.deepEqual(missing, [], "in openapi.yaml but not mounted");
  });

  test("the enumeration saw the whole inventory, including the internal routes", () => {
    assert.equal(mounted.size, documented.size);
    assert.ok([...mounted].some((r) => r.startsWith("GET /internal/v1/")));
    assert.ok(mounted.has("GET /health") && mounted.has("GET /metrics"));
    // The private-location internal route (task 13.2, ADR-0002 Accepted) is mounted and documented.
    assert.ok(
      mounted.has(
        "GET /internal/v1/organizations/{organizationId}/private-location",
      ) || [...mounted].some((r) => /\/internal\/.*private-location/.test(r)),
    );
  });

  after(async () => {
    await composition.close();
  });
});

// ---------------------------------------------------------------------------
// 2. Response contract
// ---------------------------------------------------------------------------

const ajv = new Ajv2020({ allErrors: true, strict: false, logger: false });
(addFormats as unknown as (instance: Ajv2020) => void)(ajv);

/** OpenAPI 3.0 `nullable` is not a JSON Schema keyword. Turn it into a type union in a copy. */
function normalizeNullable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(normalizeNullable);
  if (node === null || typeof node !== "object") return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node as Json)) {
    out[key] = normalizeNullable(value);
  }
  if (out["nullable"] === true && typeof out["type"] === "string") {
    out["type"] = [out["type"], "null"];
    if (Array.isArray(out["enum"]) && !out["enum"].includes(null)) {
      out["enum"] = [...out["enum"], null];
    }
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
        (value, part) =>
          (value as Json | undefined)?.[
            part.replace(/~1/g, "/").replace(/~0/g, "~")
          ],
        doc,
      ) as Json;
    assert.ok(current !== undefined, `unresolved $ref ${ref}`);
  }
  return current;
}

const errors = (v: ValidateFunction): string =>
  (v.errors ?? [])
    .map((e) => `${e.instancePath || "/"} ${e.message ?? ""}`)
    .join("; ");

/** Operation id to the statuses seen and validated. */
const seen = new Map<string, Set<number>>();

function validateReply(method: string, path: string, reply: Reply): void {
  const pathname = path.split("?")[0] ?? path;
  const where = `${method} ${pathname} -> ${reply.status}`;
  const op = findOperation(method, pathname);
  assert.ok(op !== undefined, `${where}: no operation in openapi.yaml`);
  const raw = op.responses[String(reply.status)] ?? op.responses["default"];
  assert.ok(raw !== undefined, `${where}: status not documented for ${op.id}`);
  const response = resolveRef(raw);

  const declaredHeaders = (response["headers"] ?? {}) as Json;
  for (const [name, headerRef] of Object.entries(declaredHeaders)) {
    const value = reply.headers.get(name);
    assert.ok(
      value !== null,
      `${where}: header ${name} is documented but missing`,
    );
    const header = resolveRef(headerRef);
    const validate = compile(header["schema"]);
    assert.ok(validate(value), `${where}: header ${name}: ${errors(validate)}`);
  }

  const content = (response["content"] ?? {}) as Record<string, Json>;
  if (Object.keys(content).length === 0) {
    assert.equal(
      reply.text,
      "",
      `${where}: body present but no content is documented`,
    );
  } else if (content["application/json"] !== undefined) {
    assert.match(
      reply.headers.get("content-type") ?? "",
      /application\/json/,
      `${where}: content type`,
    );
    const validate = compile(content["application/json"]["schema"]);
    assert.ok(
      validate(reply.json),
      `${where}: body: ${errors(validate)}\n${reply.text.slice(0, 400)}`,
    );
  } else {
    assert.match(
      reply.headers.get("content-type") ?? "",
      /text\/plain/,
      `${where}: content type`,
    );
  }
  (seen.get(op.id) ?? seen.set(op.id, new Set()).get(op.id))?.add(reply.status);
}

const UUID = "11111111-1111-4111-8111-111111111111";

describe(
  "every operation's responses validate against openapi.yaml",
  { skip: SKIP_REASON },
  () => {
    let c: ContractApp;
    const observed: string[] = [];

    before(async () => {
      c = await startContractApp();
      c.observers.push((method, path, reply) => {
        observed.push(`${method} ${path} ${reply.status}`);
        validateReply(method, path, reply);
      });
    });

    after(async () => {
      await c?.close();
    });

    test("a full scenario returns a documented, valid response from every operation", async () => {
      await runScenario(c);
      const missing = operations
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

    test("an anonymous request to every protected operation gives a valid 401", async () => {
      const protectedOps = operations.filter(
        (o) => (o.security ?? []).length > 0,
      );
      assert.ok(protectedOps.length > 45);
      for (const op of protectedOps) {
        const path = op.template.replace(/\{[^}]+\}/g, UUID);
        const reply = await c.call({ method: op.method, path });
        assert.equal(reply.status, 401, `${op.method} ${path}`);
        assert.equal(reply.json["error"] !== undefined, true);
      }
    });

    test("validation, not-found and bad-cursor errors use the documented envelope", async () => {
      const user = randomUUID();
      c.actors.push(user);
      const invalid = await c.call({
        as: user,
        method: "POST",
        path: "/api/v1/organizations",
        body: { organizationType: "NOT_A_TYPE" },
        headers: { "idempotency-key": randomUUID() },
      });
      assert.equal(invalid.status, 400);
      const missingKey = await c.call({
        as: user,
        method: "POST",
        path: "/api/v1/organizations",
        body: { organizationType: "NGO", legalName: "x", displayName: "y" },
      });
      assert.equal(missingKey.status, 400);
      const notFound = await c.call({
        as: user,
        method: "GET",
        path: `/api/v1/organizations/${randomUUID()}`,
      });
      assert.equal(notFound.status, 404);
      const publicNotFound = await c.call({
        as: user,
        method: "GET",
        path: `/api/v1/organizations/${randomUUID()}/public-profile`,
      });
      assert.equal(publicNotFound.status, 404);
      const forbidden = await c.call({
        as: user,
        method: "GET",
        path: "/api/v1/verification-cases",
      });
      assert.equal(forbidden.status, 403);
      const wrongScopeToken = await c.call({
        as: user,
        method: "GET",
        path: `/internal/v1/organizations/snapshots`,
      });
      assert.equal(wrongScopeToken.status, 401);
      const badCursor = await c.call({
        service: true,
        method: "GET",
        path: "/internal/v1/organizations/snapshots?cursor=not-a-cursor",
      });
      assert.equal(badCursor.status, 400);
      for (const reply of [
        invalid,
        missingKey,
        notFound,
        publicNotFound,
        forbidden,
        wrongScopeToken,
        badCursor,
      ]) {
        assert.equal(typeof reply.json["error"], "object");
      }
    });

    test("the validator rejects a body that breaks the schema", () => {
      const reply = {
        status: 200,
        text: "{}",
        json: { status: "ok", extra: true },
        headers: new Headers({
          "content-type": "application/json",
          "x-correlation-id": "abc",
        }),
      };
      assert.throws(() => validateReply("GET", "/health", reply), /body/);
      assert.throws(
        () =>
          validateReply("GET", "/health", {
            ...reply,
            json: { status: "ok", service: "organization-service" },
            headers: new Headers({ "content-type": "application/json" }),
          }),
        /x-correlation-id/,
      );
    });

    test("an undocumented path returns the 404 envelope and is not an operation", async () => {
      const res = await fetch(`${c.base}/api/v1/does-not-exist`);
      assert.equal(res.status, 404);
      const json = (await res.json()) as Json;
      assert.equal((json["error"] as Json)["code"], "NOT_FOUND");
      assert.equal(findOperation("GET", "/api/v1/does-not-exist"), undefined);
    });
  },
);
