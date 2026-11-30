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
const fx = (id, method, path, status, body, headers = json) => ({
  id,
  method,
  path,
  status: "published",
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
    [fx("me", "GET", "/api/v1/me", 200, { anything: true })],
    doc,
  );
  assert.deepEqual(r.pending, ["me"]);
  assert.equal(r.failures.length, 0);
});

test("wildcard error fixtures are pending but must match ErrorEnvelope", () => {
  const good = fx("g", "GET", "*", 401, {
    error: { code: "UNAUTHENTICATED", message: "m", correlationId: "c1" },
  });
  const bad = fx("b", "GET", "*", 401, {
    error: { code: "lower", message: "m", correlationId: "c1" },
  });
  const r = validateFixtures([good, bad], doc);
  assert.deepEqual(r.pending, ["g"]);
  assert.equal(r.failures[0].id, "b");
});
