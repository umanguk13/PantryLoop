import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  isCataloguedScope,
  isKnownServiceAudience,
  isServiceTokenClaims,
  isServiceTokenHeader,
  SERVICE_SCOPE_CATALOG as catalog,
} from "./index.ts";

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const SCOPE_NAME = /^[a-z]+:[a-z]+(-[a-z]+)*$/;

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* sourceFiles(full);
    else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) yield full;
  }
}

/** Quoted literals in non-test Gateway source that look like scopes or audiences. */
function gatewayUsage(): { scopes: Set<string>; audiences: Set<string> } {
  const scopes = new Set<string>();
  const audiences = new Set<string>();
  const prefixes = new Set(catalog.scopes.map((s) => s.scope.split(":")[0]));
  for (const file of sourceFiles(
    join(repoRoot, "apps", "api-gateway", "src"),
  )) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/["']([a-z][a-z0-9-]*:[a-z][a-z-]*)["']/g)) {
      const value = m[1] as string;
      if (prefixes.has(value.split(":")[0] as string)) scopes.add(value);
    }
    for (const m of text.matchAll(/["']([a-z][a-z0-9-]*-service)["']/g)) {
      audiences.add(m[1] as string);
    }
  }
  return { scopes, audiences };
}

test("catalog: audiences, callers and scope entries are well formed and unique", () => {
  const audiences = catalog.audiences;
  assert.equal(new Set(audiences).size, audiences.length);
  assert.equal(audiences.length, 8);
  assert.ok(catalog.callers.includes("api-gateway"));
  assert.equal(
    isKnownServiceAudience("api-gateway"),
    false,
    "the Gateway never receives a service token (R20)",
  );
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const entry of catalog.scopes) {
    assert.match(entry.id, /^SC-\d{2}$/);
    assert.match(entry.scope, SCOPE_NAME);
    assert.ok(!ids.has(entry.id), `duplicate id ${entry.id}`);
    assert.ok(!names.has(entry.scope), `duplicate scope ${entry.scope}`);
    ids.add(entry.id);
    names.add(entry.scope);
    assert.ok(entry.audiences.length > 0 && entry.callers.length > 0);
    for (const a of entry.audiences)
      assert.ok(audiences.includes(a), `${entry.id} audience ${a}`);
    for (const c of entry.callers)
      assert.ok(catalog.callers.includes(c), `${entry.id} caller ${c}`);
    for (const a of entry.audiences)
      assert.ok(
        !entry.callers.includes(a),
        `${entry.id}: ${a} would call itself`,
      );
  }
  assert.equal(catalog.scopes.length, 10);
});

test("catalog: matches the A1.5 scope names", () => {
  assert.deepEqual(
    catalog.scopes.map((s) => s.scope),
    [
      "organization:read-membership",
      "organization:read-snapshot",
      "location:read-private",
      "donation:read-reservability",
      "donation:read-snapshot",
      "matching:evaluate",
      "matching:read-policy",
      "reservation:read-snapshot",
      "fulfillment:read-snapshot",
      "audit:read-bulk",
    ],
  );
});

test("Gateway outbound scope is the single R57 pair and is catalogued for api-gateway", () => {
  const outbound = catalog.gatewayOutbound;
  assert.equal(outbound.method, "GET");
  assert.equal(
    outbound.path,
    "/internal/v1/users/{userId}/membership-snapshot",
  );
  assert.equal(outbound.audience, "organization-service");
  assert.deepEqual(outbound.scopes, ["organization:read-membership"]);
  const gatewayScopes = catalog.scopes.filter((s) =>
    s.callers.includes("api-gateway"),
  );
  assert.deepEqual(
    gatewayScopes.map((s) => s.scope),
    ["organization:read-membership"],
    "the Gateway holds no other scope",
  );
  assert.ok(
    isCataloguedScope(
      "organization:read-membership",
      "organization-service",
      "api-gateway",
    ),
  );
});

test("every scope and audience used in Gateway source is in the catalog", () => {
  const used = gatewayUsage();
  assert.ok(
    used.scopes.size > 0,
    "scan found no scope literal; the scan is broken",
  );
  assert.ok(
    used.audiences.size > 0,
    "scan found no audience literal; the scan is broken",
  );
  for (const scope of used.scopes) {
    assert.ok(
      catalog.scopes.some((s) => s.scope === scope),
      `Gateway uses scope ${scope} absent from service-scopes.json`,
    );
  }
  for (const audience of used.audiences) {
    assert.ok(
      isKnownServiceAudience(audience),
      `Gateway uses audience ${audience} absent from service-scopes.json`,
    );
  }
  // Gateway may only use the R57 scope.
  for (const scope of used.scopes)
    assert.equal(scope, "organization:read-membership");
});

test("token claims schema: valid and invalid samples", () => {
  const good = {
    caller: "api-gateway",
    audience: "organization-service",
    scopes: ["organization:read-membership"],
    expiresAt: 1_800_000_000,
  };
  assert.equal(isServiceTokenClaims(good), true);
  const bad: unknown[] = [
    null,
    {},
    { ...good, scopes: [] },
    { ...good, scopes: ["a:b", "a:b"] },
    { ...good, scopes: ["Not A Scope"] },
    { ...good, expiresAt: 1.5 },
    { ...good, expiresAt: "1" },
    { ...good, caller: "Gateway" },
    { ...good, extra: true },
    { caller: good.caller, audience: good.audience, scopes: good.scopes },
  ];
  for (const sample of bad)
    assert.equal(isServiceTokenClaims(sample), false, JSON.stringify(sample));
});

test("token header schema: asymmetric alg, kid and typ required", () => {
  assert.equal(
    isServiceTokenHeader({
      alg: "ES256",
      kid: "gw-2026-11",
      typ: "service+jwt",
    }),
    true,
  );
  const bad: unknown[] = [
    { alg: "HS256", kid: "k", typ: "service+jwt" },
    { alg: "none", kid: "k", typ: "service+jwt" },
    { alg: "ES256", typ: "service+jwt" },
    { alg: "ES256", kid: "k", typ: "JWT" },
    { alg: "ES256", kid: "bad kid", typ: "service+jwt" },
  ];
  for (const sample of bad)
    assert.equal(isServiceTokenHeader(sample), false, JSON.stringify(sample));
});
