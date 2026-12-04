// PL-001 task 3.3 (Requirement 3.3): the strict family of tsconfig.base.json must hold,
// unweakened, in tsconfig.frontend.base.json and in every frontend project tsconfig.
// Run with: node --test tools/scripts/frontend-tsconfig-strict.test.mjs  (or `pnpm test:frontend-tsconfig`)
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const STRICT_FAMILY = /^strict/;
const EXTRA_FLAGS = [
  "noUncheckedIndexedAccess",
  "exactOptionalPropertyTypes",
  "noImplicitOverride",
  "noPropertyAccessFromIndexSignature",
];
const isStrictFlag = (name) =>
  STRICT_FAMILY.test(name) || EXTRA_FLAGS.includes(name);

// Resolves compilerOptions through the relative `extends` chain (child overrides parent).
const resolveOptions = (file, seen = new Set()) => {
  assert.ok(!seen.has(file), `circular extends at ${file}`);
  seen.add(file);
  const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
  assert.equal(error, undefined, `cannot parse ${relative(root, file)}`);
  const parents = [].concat(config.extends ?? []);
  let options = {};
  for (const parent of parents) {
    assert.ok(
      parent.startsWith("."),
      `${relative(root, file)} extends non-relative "${parent}"`,
    );
    const parentFile = resolve(
      dirname(file),
      parent.endsWith(".json") ? parent : `${parent}.json`,
    );
    options = { ...options, ...resolveOptions(parentFile, seen) };
  }
  return { ...options, ...(config.compilerOptions ?? {}) };
};

const findTsconfigs = (dir) => {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findTsconfigs(full));
    else if (/^tsconfig.*\.json$/.test(entry.name)) out.push(full);
  }
  return out;
};

const baseFile = join(root, "tsconfig.base.json");
const frontendBaseFile = join(root, "tsconfig.frontend.base.json");
const baseOptions = resolveOptions(baseFile);
const strictFlags = Object.entries(baseOptions).filter(([name]) =>
  isStrictFlag(name),
);

const assertHolds = (file) => {
  const actual = resolveOptions(file);
  for (const [name, expected] of strictFlags) {
    assert.equal(
      actual[name],
      expected,
      `${relative(root, file)}: "${name}" is ${JSON.stringify(actual[name])}, expected ${JSON.stringify(expected)}`,
    );
  }
};

test("tsconfig.base.json declares the full strict family as true", () => {
  const names = strictFlags.map(([name]) => name);
  for (const required of ["strict", ...EXTRA_FLAGS]) {
    assert.ok(names.includes(required), `missing ${required} in base`);
  }
  for (const [name, value] of strictFlags) {
    assert.equal(value, true, `${name} must be true in tsconfig.base.json`);
  }
});

test("tsconfig.frontend.base.json keeps every strict flag unweakened", () => {
  assert.ok(
    existsSync(frontendBaseFile),
    "tsconfig.frontend.base.json missing",
  );
  assertHolds(frontendBaseFile);
});

const projectFiles = [
  ...findTsconfigs(join(root, "apps", "frontend")),
  ...findTsconfigs(join(root, "libs", "frontend")),
];

test("at least one frontend project tsconfig is discovered", () => {
  assert.ok(projectFiles.length > 0);
});

for (const file of projectFiles) {
  test(`${relative(root, file).replaceAll("\\", "/")} keeps every strict flag unweakened`, () => {
    assertHolds(file);
  });
}
