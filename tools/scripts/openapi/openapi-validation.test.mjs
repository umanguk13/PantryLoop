// A8: OpenAPI validation must pass on the real specs and fail on a deliberately invalid one.
// Run with: node --test tools/scripts/openapi/openapi-validation.test.mjs  (or `pnpm test:openapi`)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkErrorEnvelopeSync,
  createResponseValidator,
  lintSpecs,
  loadLocations,
  readSpec,
  repoRoot,
} from "./openapi-validation.mjs";

const FIXTURE = "tools/fixtures/openapi/invalid.openapi.yaml";
const GATEWAY = "apps/api-gateway/openapi.yaml";
const CLI = join(repoRoot, "tools/scripts/openapi/validate-openapi.mjs");

const headers = (values) => ({
  get: (name) => values[name.toLowerCase()] ?? null,
});
const json = (status, body, extra = {}) => ({
  status,
  headers: headers({ "content-type": "application/json", ...extra }),
  body: JSON.stringify(body),
});

test("lint fails on the invalid-spec fixture", () => {
  const result = lintSpecs([FIXTURE]);
  assert.equal(result.ok, false);
  const rules = result.problems.map((p) => p.ruleId);
  assert.ok(rules.includes("struct"), `expected struct errors, got ${rules}`);
  assert.ok(
    result.problems.some((p) => /version/.test(p.message)),
    "expected the missing info.version to be reported",
  );
  console.log(
    `Fixture rejected with ${result.problems.length} error(s), e.g. ${result.problems[0].message}`,
  );
});

test("lint passes on a valid skeleton spec", () => {
  assert.deepEqual(lintSpecs([GATEWAY]), { ok: true, problems: [] });
});

test("the fixture is not in the default validation list", async () => {
  const locations = Object.values(await loadLocations());
  assert.ok(locations.every((l) => !l.includes("fixtures")));
});

test("response validator accepts conforming responses", () => {
  const v = createResponseValidator(readSpec(GATEWAY));
  assert.deepEqual(
    v.validate(
      "/health",
      "get",
      json(
        200,
        { status: "ok", service: "api-gateway" },
        { "x-correlation-id": "abc" },
      ),
    ),
    [],
  );
});

test("response validator rejects wrong body, header, content type and status", () => {
  const v = createResponseValidator(readSpec(GATEWAY));
  const corr = { "x-correlation-id": "abc" };
  const wrongBody = v.validate(
    "/health",
    "get",
    json(200, { status: "up" }, corr),
  );
  assert.ok(
    wrongBody.some((p) => p.startsWith("body")),
    String(wrongBody),
  );
  assert.ok(
    v
      .validate("/health", "get", json(200, { status: "ok", service: "x" }))
      .includes("header x-correlation-id missing"),
  );
  assert.ok(
    v
      .validate("/health", "get", {
        status: 200,
        headers: headers({ "content-type": "text/html", ...corr }),
        body: "<p/>",
      })
      .some((p) => p.startsWith("content-type")),
  );
  assert.ok(
    v
      .validate("/nope", "get", json(200, {}))
      .some((p) => /not documented/.test(p)),
  );
  // A default (error) response must be an error envelope.
  assert.ok(
    v.validate("/health", "get", json(500, { oops: true }, corr)).length > 0,
  );
});

test("ErrorEnvelope sync passes for the real spec and detects drift", () => {
  const spec = readSpec(GATEWAY);
  assert.deepEqual(checkErrorEnvelopeSync(spec), []);
  const drifted = structuredClone(spec);
  drifted.components.schemas.ErrorEnvelope.properties.error.properties.message.maxLength = 999;
  assert.equal(checkErrorEnvelopeSync(drifted).length, 1);
  const missing = structuredClone(spec);
  delete missing.components.schemas.ErrorEnvelope;
  assert.equal(checkErrorEnvelopeSync(missing).length, 1);
});

// Only meaningful while the Python spec is absent. Task 12 creates it, and this test then skips.
const pythonSpecPending = !existsSync(
  join(repoRoot, "services/ai-intelligence-service/openapi.yaml"),
);

test(
  "CLI passes by default with the Python spec pending, and fails with --strict-pending",
  { skip: !pythonSpecPending && "Python spec exists" },
  () => {
    const run = (...args) =>
      spawnSync(process.execPath, [CLI, ...args], {
        cwd: repoRoot,
        encoding: "utf8",
      });
    const ok = run();
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /PENDING ai-intelligence-service/);
    const strict = run("--strict-pending");
    assert.equal(strict.status, 1);
    assert.match(strict.stderr, /ai-intelligence-service/);
  },
);
