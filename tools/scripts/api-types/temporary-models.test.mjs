// Verifies the TEMPORARY marker registry (PL-001 task 21.2, Requirement 21.4).
//   pnpm test:temporary-models
// Every `// TEMPORARY(contract: <ref>, reconcile: task 46)` marker under libs/frontend must be in
// tools/scripts/api-types/temporary-models.json, and every registry entry must have a marker.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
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
const SKIP_DIRS = new Set([
  "node_modules",
  "generated",
  "dist",
  "coverage",
  ".angular",
]);
const MARKER = /^\s*\/\/ TEMPORARY\(contract: (.+), reconcile: task 46\)\s*$/;
const LOOSE_MARKER = /\/\/ TEMPORARY\(/;
const DECLARATION =
  /^\s*(?:export\s+)?(?:declare\s+)?(?:async\s+)?(?:function|const|let|interface|type|class|enum)\s+([A-Za-z_$][\w$]*)/;

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* sourceFiles(join(dir, entry.name));
    } else if (entry.name.endsWith(".ts")) {
      yield join(dir, entry.name);
    }
  }
}

/** Returns markers found in source: `{ file, symbol, contract }`. Throws on a malformed marker. */
export function scanMarkers(root = ROOT) {
  const found = [];
  const base = join(root, "libs", "frontend");
  for (const path of sourceFiles(base)) {
    const file = relative(root, path).split(sep).join("/");
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      if (!LOOSE_MARKER.test(line)) return;
      const match = MARKER.exec(line);
      assert.ok(
        match,
        `${file}:${index + 1} malformed TEMPORARY marker: ${line.trim()}`,
      );
      let symbol;
      for (let next = index + 1; next < lines.length; next += 1) {
        const text = lines[next].trim();
        if (
          text === "" ||
          text.startsWith("//") ||
          text.startsWith("/*") ||
          text.startsWith("*")
        )
          continue;
        symbol = DECLARATION.exec(lines[next])?.[1];
        break;
      }
      assert.ok(
        symbol,
        `${file}:${index + 1} TEMPORARY marker is not followed by a declaration`,
      );
      found.push({ file, symbol, contract: match[1] });
    });
  }
  return found;
}

const key = (entry) => `${entry.file}#${entry.symbol}`;
const sorted = (entries) =>
  [...entries].sort((a, b) => key(a).localeCompare(key(b)));

test("every TEMPORARY marker is registered, and every registry entry has a marker", () => {
  const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf8"));
  assert.ok(Array.isArray(registry.models), "registry.models must be an array");
  const found = scanMarkers();
  assert.ok(found.length > 0, "no TEMPORARY markers found");
  const markerFields = registry.models.map(({ file, symbol, contract }) => ({
    file,
    symbol,
    contract,
  }));
  assert.deepEqual(sorted(found), sorted(markerFields));
});

test("generatedPath and generatedSchema, when present, are non-empty strings", () => {
  const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf8"));
  for (const entry of registry.models) {
    if ("generatedPath" in entry)
      assert.match(
        entry.generatedPath,
        /^\/\S*$/,
        `${key(entry)} generatedPath`,
      );
    if ("generatedSchema" in entry)
      assert.match(
        entry.generatedSchema,
        /^[A-Za-z_]\w*$/,
        `${key(entry)} generatedSchema`,
      );
  }
});

test("registry keys are unique and each entry cites a missing contract", () => {
  const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf8"));
  const keys = registry.models.map(key);
  assert.equal(new Set(keys).size, keys.length, "duplicate registry entry");
  for (const entry of registry.models) {
    assert.match(entry.contract, /\S/, `${key(entry)} has an empty contract`);
    assert.match(
      entry.contract,
      /openapi\.yaml/,
      `${key(entry)} must name the missing OpenAPI contract`,
    );
  }
});
