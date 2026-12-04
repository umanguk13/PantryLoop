// Contract test (PL-001 task 21.3, Requirement 21.4).
//   pnpm test:temporary-conflicts
// Fails when the generated gateway types define a contract that a TEMPORARY-marked model still
// stands in for. Registry entries name it through optional `generatedPath` / `generatedSchema`.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const REGISTRY_PATH = join(
  ROOT,
  "tools",
  "scripts",
  "api-types",
  "temporary-models.json",
);
const GENERATED_PATH = join(
  ROOT,
  "libs",
  "frontend",
  "core",
  "api",
  "src",
  "generated",
  "gateway.ts",
);

/** Extracts the path keys and component schema names from openapi-typescript output. */
export function readGenerated(source) {
  const lines = source.split(/\r?\n/);
  const paths = new Set();
  const schemas = new Set();
  let section = "";
  let inSchemas = false;
  for (const line of lines) {
    if (/^export interface paths \{/.test(line)) section = "paths";
    else if (/^export interface components \{/.test(line))
      section = "components";
    else if (
      /^(export|\})/.test(line) &&
      !/^export interface (paths|components) \{/.test(line)
    ) {
      if (/^\}/.test(line)) section = "";
    }
    if (section === "paths") {
      const match = /^ {4}"(\/[^"]*)": \{/.exec(line);
      if (match) paths.add(match[1]);
    } else if (section === "components") {
      if (/^ {4}schemas: \{/.test(line)) inSchemas = true;
      else if (/^ {4}\};?$/.test(line)) inSchemas = false;
      else if (inSchemas) {
        const match = /^ {8}([A-Za-z_]\w*)\??: /.exec(line);
        if (match) schemas.add(match[1]);
      }
    }
  }
  return { paths, schemas };
}

/** Returns `{ conflicts, pending }` arrays of human-readable strings. */
export function checkConflicts(registry, generatedSource) {
  const { paths, schemas } = readGenerated(generatedSource);
  const conflicts = [];
  const pending = [];
  for (const entry of registry.models) {
    const id = `${entry.file}#${entry.symbol}`;
    const hits = [];
    if (entry.generatedPath && paths.has(entry.generatedPath))
      hits.push(`path ${entry.generatedPath}`);
    if (entry.generatedSchema && schemas.has(entry.generatedSchema))
      hits.push(`schema ${entry.generatedSchema}`);
    if (hits.length > 0) {
      conflicts.push(
        `${id} is marked TEMPORARY but the generated types now define ${hits.join(" and ")}. ` +
          `Reconcile: replace the TEMPORARY model with the generated type, remove the marker and the registry entry.`,
      );
    } else {
      pending.push(id);
    }
  }
  return { conflicts, pending };
}

const loadRegistry = () => JSON.parse(readFileSync(REGISTRY_PATH, "utf8"));

test("no TEMPORARY model conflicts with the generated gateway types", () => {
  const registry = loadRegistry();
  const { conflicts, pending } = checkConflicts(
    registry,
    readFileSync(GENERATED_PATH, "utf8"),
  );
  console.log(
    `temporary models pending (contract not yet published): ${pending.length}/${registry.models.length}`,
  );
  for (const id of pending) console.log(`  pending: ${id}`);
  assert.deepEqual(conflicts, [], conflicts.join("\n"));
});

test("fails with a reconcile message when a generated path or schema for a TEMPORARY model appears", () => {
  const registry = loadRegistry();
  // Task 46.1 removed every real generatedPath entry, so the path case uses a synthetic one.
  const withPath = {
    file: "p.ts",
    symbol: "PathFixture",
    contract: "x openapi.yaml",
    generatedPath: "/api/v1/fixture-path",
  };
  const registryWithSchema = {
    models: [
      ...registry.models,
      withPath,
      {
        file: "f.ts",
        symbol: "Fixture",
        contract: "x openapi.yaml",
        generatedSchema: "FixtureSchema",
      },
    ],
  };
  const dir = mkdtempSync(join(tmpdir(), "temporary-conflicts-"));
  try {
    const fixture = join(dir, "gateway.ts");
    writeFileSync(
      fixture,
      [
        "export interface paths {",
        `    "${withPath.generatedPath}": {`,
        "        parameters: {};",
        "    };",
        "}",
        "export interface components {",
        "    schemas: {",
        "        FixtureSchema: {",
        "            id: string;",
        "        };",
        "    };",
        "}",
        "",
      ].join("\n"),
    );
    const { conflicts } = checkConflicts(
      registryWithSchema,
      readFileSync(fixture, "utf8"),
    );
    assert.ok(
      conflicts.some(
        (c) =>
          c.includes(withPath.symbol) &&
          c.includes(`path ${withPath.generatedPath}`),
      ),
    );
    assert.ok(
      conflicts.some(
        (c) => c.includes("#Fixture") && c.includes("schema FixtureSchema"),
      ),
    );
    for (const message of conflicts)
      assert.match(
        message,
        /Reconcile: replace the TEMPORARY model with the generated type/,
      );
    assert.throws(
      () => assert.deepEqual(conflicts, [], conflicts.join("\n")),
      /Reconcile/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readGenerated reads the real gateway.ts shape", () => {
  const { paths, schemas } = readGenerated(
    readFileSync(GENERATED_PATH, "utf8"),
  );
  assert.ok(paths.has("/health"));
  assert.ok(schemas.has("ErrorEnvelope"));
});
