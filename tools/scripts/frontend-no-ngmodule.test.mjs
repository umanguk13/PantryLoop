// PL-001 Requirement 5.2: no NgModule anywhere in frontend sources.
// Run with: node --test tools/scripts/frontend-no-ngmodule.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKIP = new Set(["node_modules", "dist", "coverage", ".nx"]);
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });

test("frontend sources declare no NgModule", () => {
  const offenders = [
    ...walk(join(root, "apps", "frontend")),
    ...walk(join(root, "libs", "frontend")),
  ]
    .filter((file) => /\.ts$/.test(file) && !/\.(test|spec)\.ts$/.test(file))
    .filter((file) =>
      /@NgModule\b|\bNgModule\s*\(/.test(readFileSync(file, "utf8")),
    )
    .map((file) => relative(root, file));
  assert.deepEqual(offenders, []);
});
