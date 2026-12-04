// PL-006 task 11.4 (API-001, OD-14): the Gateway route-policy fixture is consistent with openapi.yaml and with
// the Gateway's own registry. It imports the Gateway's pure `resolveRoute` and registry read-only and applies
// nothing to them.
import assert from "node:assert/strict";
import { test } from "node:test";
// eslint-disable-next-line @nx/enforce-module-boundaries -- contract test deliberately reads PL-002 gateway sources (no lib export exists)
import {
  ROUTE_REGISTRY,
  resolveRoute,
} from "../../../../api-gateway/src/authorization/route-registry.ts";
import {
  OD14_RATE_RECOMMENDATION,
  PL006_PROPOSED_PATTERNS,
  PL006_ROUTE_ENTRIES,
} from "./gateway-route-policy.fixture.ts";
import { documentedOperations } from "./openapi-support.ts";

const sample = (path: string): string =>
  path.replace(/\{[^}]+\}/g, "sample-id");

const publicOperations = documentedOperations().filter((op) =>
  op.path.startsWith("/api/v1"),
);

test("the documented public API is not empty", () => {
  assert.ok(publicOperations.length >= 9, `${publicOperations.length} routes`);
});

test("every documented public route resolves to a fixture entry owned by matching-service", () => {
  for (const op of publicOperations) {
    const entry = resolveRoute(op.method, sample(op.path), PL006_ROUTE_ENTRIES);
    assert.ok(
      entry !== undefined,
      `no fixture entry for ${op.method} ${op.path}`,
    );
    assert.equal(entry.owner, "matching-service");
  }
});

test("every fixture entry that is not a proposal equals what the Gateway registry resolves today", () => {
  for (const op of publicOperations) {
    const wanted = resolveRoute(
      op.method,
      sample(op.path),
      PL006_ROUTE_ENTRIES,
    );
    const today = resolveRoute(op.method, sample(op.path));
    assert.ok(
      wanted !== undefined && today !== undefined,
      `${op.method} ${op.path}`,
    );
    if (PL006_PROPOSED_PATTERNS.includes(wanted.pattern)) {
      assert.notEqual(today.rateClass, wanted.rateClass);
      continue;
    }
    assert.equal(today.id, wanted.id, `${op.method} ${op.path}`);
    assert.equal(today.owner, wanted.owner);
    assert.deepEqual(today.access, wanted.access);
    assert.equal(today.rateClass, wanted.rateClass);
    assert.equal(today.bodyClass, wanted.bodyClass);
    assert.equal(today.timeoutClass, wanted.timeoutClass);
  }
});

test("only the rebuild route differs from the registry, and it is a proposal", () => {
  assert.deepEqual(
    [...PL006_PROPOSED_PATTERNS],
    ["/api/v1/match-policies/rebuild-projections"],
  );
  const entry = resolveRoute(
    "POST",
    "/api/v1/match-policies/rebuild-projections",
    PL006_ROUTE_ENTRIES,
  );
  assert.equal(entry?.rateClass, "sensitive");
  assert.deepEqual(entry?.access, { kind: "PLATFORM_ADMIN" });
});

test("internal routes are never routed by the Gateway", () => {
  for (const op of documentedOperations().filter((o) =>
    o.path.startsWith("/internal/v1"),
  )) {
    assert.equal(
      resolveRoute(op.method, sample(op.path), PL006_ROUTE_ENTRIES),
      undefined,
    );
    assert.equal(resolveRoute(op.method, sample(op.path)), undefined);
  }
  assert.equal(
    ROUTE_REGISTRY.some((entry) => entry.pattern.startsWith("/internal")),
    false,
  );
});

test("the OD-14 recommendation is a proposal, names no numeric threshold, and uses an existing class", () => {
  assert.equal(OD14_RATE_RECOMMENDATION.status, "PROPOSAL");
  assert.ok(
    ["general", "sensitive"].includes(
      OD14_RATE_RECOMMENDATION.marketplaceSearch.recommendedClass,
    ),
  );
  assert.equal(OD14_RATE_RECOMMENDATION.internalEvaluate.gatewayClass, null);
  assert.doesNotMatch(
    JSON.stringify(OD14_RATE_RECOMMENDATION),
    /\b\d+\s*(requests|req|per)\b/i,
  );
});
