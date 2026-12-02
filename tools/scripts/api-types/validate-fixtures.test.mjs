import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { validateFixtures } from "./validate-fixtures.mjs";

const doc = parse(
  readFileSync(
    new URL("../../../apps/api-gateway/openapi.yaml", import.meta.url),
    "utf8",
  ),
);

const json = {
  "content-type": "application/json",
  "x-correlation-id": "abc-1",
};
const fx = (
  id,
  method,
  path,
  status,
  body,
  headers = json,
  declared = "validated",
) => ({
  id,
  method,
  path,
  status: declared,
  source: "test",
  response: { status, headers, body },
});

test("matching fixture validates", () => {
  const r = validateFixtures(
    [
      fx("health", "GET", "/health", 200, {
        status: "ok",
        service: "api-gateway",
      }),
    ],
    doc,
  );
  assert.deepEqual(r.validated, ["health"]);
  assert.equal(r.failures.length, 0);
});

test("default error response validates an error envelope on a published path", () => {
  const body = {
    error: { code: "NOT_FOUND", message: "nope", correlationId: "abc-1" },
  };
  const r = validateFixtures([fx("e404", "GET", "/health", 404, body)], doc);
  assert.deepEqual(r.validated, ["e404"]);
});

test("mismatching body fails", () => {
  const r = validateFixtures(
    [fx("bad", "GET", "/health", 200, { status: "nope" })],
    doc,
  );
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0].problems[0], /^body:/);
});

test("mismatching header fails", () => {
  const headers = { ...json, "x-correlation-id": "has spaces!" };
  const r = validateFixtures(
    [
      fx(
        "badh",
        "GET",
        "/health",
        200,
        { status: "ok", service: "x" },
        headers,
      ),
    ],
    doc,
  );
  assert.match(r.failures[0].problems[0], /^header x-correlation-id/);
});

test("unpublished endpoint is pending", () => {
  const r = validateFixtures(
    [
      fx(
        "list",
        "GET",
        "/api/v1/donations",
        200,
        { anything: true },
        json,
        "pending",
      ),
    ],
    doc,
  );
  assert.deepEqual(r.pending, ["list"]);
  assert.equal(r.failures.length, 0);
});

test("published /api/v1/me validates and a body without platformRoles fails", () => {
  const me = {
    userId: "u1",
    provider: "supabase",
    memberships: [],
    platformRoles: [],
    activeOrganizationId: null,
  };
  const noStore = { ...json, "cache-control": "no-store" };
  const ok = validateFixtures(
    [fx("me", "GET", "/api/v1/me", 200, me, noStore)],
    doc,
  );
  assert.deepEqual(ok.validated, ["me"]);
  const { platformRoles: _omitted, ...legacy } = me;
  const bad = validateFixtures(
    [fx("old", "GET", "/api/v1/me", 200, legacy, noStore)],
    doc,
  );
  assert.match(bad.failures[0].problems[0], /platformRoles/);
});

test("a declared status that disagrees with the published description fails", () => {
  const r = validateFixtures(
    [
      fx(
        "stale",
        "GET",
        "/api/v1/donations",
        200,
        { anything: true },
        json,
        "validated",
      ),
    ],
    doc,
  );
  assert.match(r.failures[0].problems[0], /declared status "validated"/);
});

test("wildcard error fixtures are validated against ErrorEnvelope when they match", () => {
  const good = fx("g", "GET", "*", 401, {
    error: { code: "UNAUTHENTICATED", message: "m", correlationId: "c1" },
  });
  const bad = fx("b", "GET", "*", 401, {
    error: { code: "lower", message: "m", correlationId: "c1" },
  });
  const r = validateFixtures([good, bad], doc);
  assert.deepEqual(r.validated, ["g"]);
  assert.deepEqual(r.pending, []);
  assert.equal(r.failures[0].id, "b");
});
