// PL-001 task 53.2 (Requirement 41.2): the Design_System_Document must name every exported
// component of libs/frontend/shared/ui.
// Run with: node --test tools/scripts/design-system-doc.test.mjs  (or `pnpm test:design-system-doc`).
//
// "Exported component" means a class whose name ends in `Component` and that is exported from
// libs/frontend/shared/ui/src/index.ts, directly or through `export { ... } from` and
// `export * from` re-exports (followed recursively). Type-only exports (`export type { ... }`)
// are not components. A component that is declared but not exported (for example
// StateLayoutComponent) is internal and does not need to be in the document.
// The document must contain the class name as a whole word.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const INDEX = join(root, "libs/frontend/shared/ui/src/index.ts");
const DOC = join(root, "docs/architecture/frontend-design-system.md");

const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const resolveModule = (fromFile, spec) => {
  const base = resolve(dirname(fromFile), spec.replace(/\.(js|ts)$/, ""));
  for (const c of [`${base}.ts`, join(base, "index.ts")]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return undefined;
};

/** Value exports (not `export type`) of a module, following re-exports. Maps name to defining file. */
export const valueExports = (file, seen = new Set()) => {
  const out = new Map();
  if (seen.has(file)) return out;
  seen.add(file);
  const src = stripComments(readFileSync(file, "utf8"));
  for (const m of src.matchAll(
    /export\s+(?!type\b)\{([^}]*)\}(?:\s*from\s*["']([^"']+)["'])?/g,
  )) {
    const target = m[2] ? resolveModule(file, m[2]) : file;
    for (const part of (m[1] ?? "").split(",")) {
      const p = part.trim();
      if (!p || /^type\s/.test(p)) continue;
      const as = /^([\w$]+)\s+as\s+([\w$]+)$/.exec(p);
      out.set(as ? as[2] : p, { file: target, local: as ? as[1] : p });
    }
  }
  for (const m of src.matchAll(/export\s+\*\s+from\s*["']([^"']+)["']/g)) {
    const target = m[1]?.startsWith(".")
      ? resolveModule(file, m[1])
      : undefined;
    if (target) for (const [k, v] of valueExports(target, seen)) out.set(k, v);
  }
  for (const m of src.matchAll(/export\s+(?:abstract\s+)?class\s+([\w$]+)/g)) {
    out.set(m[1], { file, local: m[1] });
  }
  return out;
};

/** Names of exported component classes of the shared/ui entry point. */
export const exportedComponents = (indexFile = INDEX) => {
  const names = [];
  for (const [name, { file, local }] of valueExports(indexFile)) {
    if (!name.endsWith("Component")) continue;
    const declared =
      file !== undefined &&
      new RegExp(`\\bclass\\s+${local}\\b`).test(readFileSync(file, "utf8"));
    if (declared) names.push(name);
  }
  return names.sort();
};

/** Component names that the document does not mention as a whole word. */
export const missingFromDocument = (names, doc) =>
  names.filter((n) => !new RegExp(`(?<![\\w$])${n}(?![\\w$])`).test(doc));

test("the parser finds the exported shared/ui components", () => {
  const names = exportedComponents();
  assert.ok(names.length > 0, "no exported *Component classes found");
  assert.ok(names.includes("ButtonComponent"), "ButtonComponent not found");
  assert.ok(
    !names.includes("StateLayoutComponent"),
    "StateLayoutComponent is internal and must not be treated as exported",
  );
});

test("missingFromDocument reports an unnamed component and ignores partial words", () => {
  assert.deepEqual(missingFromDocument(["FooComponent"], "no mention"), [
    "FooComponent",
  ]);
  assert.deepEqual(
    missingFromDocument(["FooComponent"], "XFooComponent only"),
    ["FooComponent"],
  );
  assert.deepEqual(
    missingFromDocument(["FooComponent"], "uses `FooComponent` here"),
    [],
  );
});

test("docs/architecture/frontend-design-system.md exists", () => {
  assert.ok(
    existsSync(DOC),
    "docs/architecture/frontend-design-system.md is missing",
  );
});

test("every exported shared/ui component is named in the Design_System_Document", () => {
  const doc = readFileSync(DOC, "utf8");
  const missing = missingFromDocument(exportedComponents(), doc);
  assert.deepEqual(
    missing,
    [],
    `docs/architecture/frontend-design-system.md does not name: ${missing.join(", ")}`,
  );
});
