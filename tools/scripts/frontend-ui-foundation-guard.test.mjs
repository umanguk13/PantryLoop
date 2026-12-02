// PL-001 task 49.4 (change-control item CC-PL001-01, Requirements 38.2 and 38.3).
// Run with: node --test tools/scripts/frontend-ui-foundation-guard.test.mjs
// (or `pnpm test:frontend-ui-foundation-guard`).
//
// Until OD-F21 permits the intended use and the migration is implemented:
//   1. no file under `apps`, `libs` or `tools` may reference a CUBA package name or a CUBA asset
//      path (Requirement 39.4: do not commit CUBA files without license permission), and
//   2. `libs/frontend/shared/ui` must still import Angular Material as the currently deployed kit.
//
// The inspection report does not establish a canonical npm package allowlist. This guard matches
// the token `cuba`, case-insensitive, in import specifiers and asset paths only:
//   - module specifiers: `import ... from "x"`, `import "x"`, `import("x")`, `require("x")`,
//     `export ... from "x"`, and CSS `@import` / `@use`;
//   - asset paths: `url(x)`, `src`/`href`/`srcset` attribute values, and any quoted string with no
//     whitespace in a JSON or source file (for example `"styles": ["node_modules/cuba/x.css"]` or a
//     dependency key such as `"@scope/cuba-theme"`).
// A token match needs a non-letter (or the start of the string) before `cuba`, and after it either
// the end, a non-letter, or an upper-case letter (`CubaTheme`, `cuba-theme`, `@cuba/ui`, `CUBA_x`).
// So `incubating` and `Cuban` do not match. `CUBAtheme` (all caps run into a lower-case word) is a
// known miss. Prose with whitespace (comments, messages) is ignored on purpose.
// Replace this guard with migration-specific boundary and conformance tests when the licensed
// integration is ready; the inspection report is at docs/architecture/frontend-cuba-inspection.md.
//
// Skipped: node_modules, dist, coverage, .angular, .nx, generated folders, native build output,
// binary files, this test, and the archive checksum verifier/test (inspection-only tooling whose
// own filenames and report path necessarily contain `cuba`). ADR and spec documents live under
// `docs` and `.kiro`, outside the scanned roots. The root package.json is scanned for dependencies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(import.meta.url);
const root = resolve(dirname(here), "..", "..");
const posix = (p) => p.split("\\").join("/");
const SELF = posix(relative(root, here));
const SKIP_FILES = new Set([
  SELF,
  "tools/scripts/verify-cuba-archive.mjs",
  "tools/scripts/verify-cuba-archive.test.mjs",
]);

const SCAN_ROOTS = ["apps", "libs", "tools"];
const EXTRA_FILES = ["package.json"];
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "coverage",
  ".angular",
  ".nx",
  ".git",
  "generated",
  "build",
  ".gradle",
  "Pods",
  "DerivedData",
]);
const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".svg",
  ".webmanifest",
]);
const MAX_BYTES = 2_000_000;

// ---------- detector ----------
/** True when `text` contains the token `cuba` as defined in the header. */
export const hasCubaToken = (text) => {
  for (const m of text.matchAll(/cuba/gi)) {
    const before = m.index === 0 ? "" : text[m.index - 1];
    const after = text[m.index + 4] ?? "";
    if (/[A-Za-z]/.test(before)) continue;
    if (/[a-z]/.test(after)) continue;
    return true;
  }
  return false;
};

const QUOTED = /(["'`])([^"'`\r\n]+)\1/g;
const URL_FN = /url\(\s*([^)\s]+)\s*\)/gi;
const ATTR = /\b(?:src|href|srcset)\s*=\s*([^\s>]+)/gi;
const SPECIFIER = [
  /\b(?:from|import|require)\s*\(?\s*(["'`])([^"'`\r\n]+)\1/g,
  /@(?:import|use|forward)\s+(?:url\(\s*)?(["'])([^"'\r\n]+)\1/g,
];

/** Returns the references to CUBA found in one file's text, as short evidence strings. */
export const findCubaReferences = (text) => {
  const found = [];
  const check = (value, kind) => {
    const v = value.replace(/^["'`]|["'`]$/g, "");
    if (hasCubaToken(v)) found.push(`${kind}: ${v.slice(0, 120)}`);
  };
  for (const re of SPECIFIER) {
    for (const m of text.matchAll(re)) check(m[2], "import specifier");
  }
  for (const m of text.matchAll(URL_FN)) check(m[1], "url()");
  for (const m of text.matchAll(ATTR)) check(m[1], "attribute path");
  for (const m of text.matchAll(QUOTED)) {
    const value = m[2];
    if (/\s/.test(value)) continue; // prose, not a package name or path
    check(value, "quoted path or name");
  }
  return [...new Set(found)];
};

// ---------- workspace walk ----------
const walk = (dir, out = []) => {
  const abs = join(root, dir);
  if (!existsSync(abs)) return out;
  for (const name of readdirSync(abs)) {
    if (SKIP_DIRS.has(name)) continue;
    const rel = `${dir}/${name}`;
    const full = join(root, rel);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(rel, out);
    } else if (
      stat.size <= MAX_BYTES &&
      TEXT_EXTENSIONS.has(name.slice(name.lastIndexOf(".")).toLowerCase()) &&
      !SKIP_FILES.has(rel)
    ) {
      out.push(rel);
    }
  }
  return out;
};

const filesToScan = () => [
  ...SCAN_ROOTS.flatMap((dir) => walk(dir)),
  ...EXTRA_FILES.filter((f) => existsSync(join(root, f))),
];

// ---------- tests ----------
test("detector: matches CUBA package names and asset paths", () => {
  const hits = [
    `import { X } from "@cuba/ui";`,
    `import "cuba-theme/styles.css";`,
    `const m = await import("ngx-cuba");`,
    `const r = require('CubaTheme');`,
    `@import "~cuba/scss/app.scss";`,
    `a { background: url(/assets/cuba/logo.svg); }`,
    `<img src="assets/CUBA/logo.png">`,
    `"styles": ["node_modules/cuba/css/style.css"]`,
    `"devDependencies": { "cuba-angular": "1.0.0" }`,
  ];
  for (const sample of hits) {
    assert.ok(findCubaReferences(sample).length > 0, `missed: ${sample}`);
  }
});

test("detector: ignores prose and words that merely contain the letters", () => {
  const clean = [
    `// Gradle will run in incubating parallel mode.`,
    `const note = "The CUBA theme is undecided (OD-F20)";`,
    `import { Cuban } from "./cuban";`,
    `import { A } from "@angular/material/button";`,
    `<img src="assets/logo.png">`,
  ];
  for (const sample of clean) {
    assert.deepEqual(
      findCubaReferences(sample),
      [],
      `false positive: ${sample}`,
    );
  }
});

test("no CUBA package or asset reference is added before the licensed migration", () => {
  const files = filesToScan();
  assert.ok(files.length > 100, `scanned only ${files.length} files`);
  const problems = [];
  for (const file of files) {
    const refs = findCubaReferences(readFileSync(join(root, file), "utf8"));
    for (const ref of refs) problems.push(`${file} -> ${ref}`);
  }
  assert.deepEqual(problems, []);
});

test("shared/ui retains Angular Material until the CUBA migration is implemented", () => {
  const ui = "libs/frontend/shared/ui/src";
  const sources = walk(ui).filter(
    (f) => f.endsWith(".ts") && !/\.(test|spec)\.ts$/.test(f),
  );
  assert.ok(sources.length > 0, "no shared/ui source files found");
  const importing = sources.filter((f) =>
    /from\s*["']@angular\/material(\/[\w-]+)*["']/.test(
      readFileSync(join(root, f), "utf8"),
    ),
  );
  assert.ok(
    importing.length > 0,
    "no non-test file in libs/frontend/shared/ui imports @angular/material",
  );
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.ok(
    Boolean(
      pkg.devDependencies?.["@angular/material"] ??
      pkg.dependencies?.["@angular/material"],
    ),
    "@angular/material is not a dependency in package.json",
  );
});
