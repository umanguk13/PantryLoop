// Tests for tools/scripts/api-types/generate.mjs (PL-001 task 21.1).
//   pnpm test:api-types
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildOutputs, loadConfig, resolveSpecs, run } from "./generate.mjs";

const SPEC = (title) => `openapi: 3.0.3
info:
  title: ${title}
  version: 0.0.1
paths:
  /ping:
    get:
      operationId: ping
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  b: { type: string }
                  a: { type: integer }
`;

const config = {
  outDir: "out",
  specs: [
    {
      namespace: "gateway",
      file: "gateway.ts",
      path: "main.yaml",
      required: true,
    },
    {
      namespace: "delta",
      file: "delta.ts",
      path: "delta.yaml",
      pathEnv: "TEST_DELTA_PATH",
      required: false,
    },
  ],
};

function workspace(t, { withDelta = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "api-types-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "main.yaml"), SPEC("Main"));
  if (withDelta) writeFileSync(join(root, "delta.yaml"), SPEC("Delta"));
  return root;
}

const quiet = () => {
  const out = { log: [], err: [] };
  out.opts = { log: (m) => out.log.push(m), errlog: (m) => out.err.push(m) };
  return out;
};

const go = (root, extra = {}) => {
  const q = quiet();
  return run({ root, config, env: {}, ...q.opts, ...extra }).then((code) => ({
    code,
    ...q,
  }));
};

test("generate then check passes, and output is types only", async (t) => {
  const root = workspace(t);
  assert.equal((await go(root)).code, 0);
  const text = readFileSync(join(root, "out", "gateway.ts"), "utf8");
  assert.match(text, /export interface paths/);
  assert.doesNotMatch(text, /\r/);
  assert.doesNotMatch(text, /\b(function|class|import)\b/);
  assert.equal(
    readFileSync(join(root, "out", "index.ts"), "utf8").includes(
      'export * as gateway from "./gateway.ts";',
    ),
    true,
  );
  const check = await go(root, { check: true });
  assert.equal(check.code, 0, check.err.join("\n"));
});

test("output is deterministic across runs and properties are alphabetized", async (t) => {
  const root = workspace(t);
  const specs = resolveSpecs(config, { root, env: {} });
  const first = await buildOutputs(specs);
  const second = await buildOutputs(specs);
  assert.deepEqual([...first.files], [...second.files]);
  const text = first.files.get("gateway.ts");
  assert.ok(text.indexOf("a?: number") < text.indexOf("b?: string"));
  assert.doesNotMatch(
    text,
    new RegExp(root.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")),
  );
});

test("check fails when a committed file is edited, missing or unexpected", async (t) => {
  const root = workspace(t);
  await go(root);
  const file = join(root, "out", "gateway.ts");
  writeFileSync(file, readFileSync(file, "utf8") + "// drift\n");
  let result = await go(root, { check: true });
  assert.equal(result.code, 1);
  assert.match(result.err.join("\n"), /out of date: gateway\.ts/);

  await go(root); // regenerate
  writeFileSync(join(root, "out", "extra.ts"), "export {};\n");
  result = await go(root, { check: true });
  assert.equal(result.code, 1);
  assert.match(result.err.join("\n"), /unexpected: extra\.ts/);

  rmSync(join(root, "out"), { recursive: true });
  result = await go(root, { check: true });
  assert.equal(result.code, 1);
  assert.match(result.err.join("\n"), /missing: gateway\.ts/);
});

test("check fails when the source spec changes after generation", async (t) => {
  const root = workspace(t);
  await go(root);
  writeFileSync(
    join(root, "main.yaml"),
    SPEC("Main").replace("operationId: ping", "operationId: pong"),
  );
  const result = await go(root, { check: true });
  assert.equal(result.code, 1);
  assert.match(result.err.join("\n"), /out of date: gateway\.ts/);
});

test("check does not write into the committed output directory", async (t) => {
  const root = workspace(t);
  const result = await go(root, { check: true });
  assert.equal(result.code, 1);
  assert.equal(existsSync(join(root, "out")), false);
});

test("optional delta is skipped when absent and generated when present", async (t) => {
  const root = workspace(t);
  const absent = await go(root);
  assert.equal(absent.code, 0);
  assert.match(absent.log.join("\n"), /SKIP delta/);
  assert.equal(existsSync(join(root, "out", "delta.ts")), false);

  writeFileSync(join(root, "delta.yaml"), SPEC("Delta"));
  assert.equal((await go(root)).code, 0);
  assert.match(
    readFileSync(join(root, "out", "index.ts"), "utf8"),
    /export \* as delta from "\.\/delta\.ts";/,
  );
  assert.equal((await go(root, { check: true })).code, 0);
});

test("pathEnv overrides the delta path, and a dropped optional input removes its file", async (t) => {
  const root = workspace(t);
  mkdirSync(join(root, "elsewhere"));
  writeFileSync(join(root, "elsewhere", "d.yaml"), SPEC("Delta"));
  const env = { TEST_DELTA_PATH: join("elsewhere", "d.yaml") };
  assert.equal((await go(root, { env })).code, 0);
  assert.equal(existsSync(join(root, "out", "delta.ts")), true);
  assert.equal((await go(root)).code, 0);
  assert.equal(existsSync(join(root, "out", "delta.ts")), false);
});

test("a missing required input fails", async (t) => {
  const root = workspace(t);
  rmSync(join(root, "main.yaml"));
  const result = await go(root);
  assert.equal(result.code, 1);
  assert.match(
    result.err.join("\n"),
    /Required OpenAPI input for "gateway" not found/,
  );
});

test("the repository config points at the gateway spec and the core/api generated folder", () => {
  const real = loadConfig();
  assert.equal(real.outDir, "libs/frontend/core/api/src/generated");
  assert.equal(real.specs[0].path, "apps/api-gateway/openapi.yaml");
  assert.equal(real.specs[0].required, true);
  assert.ok(real.specs.slice(1).every((s) => s.required === false));
});
