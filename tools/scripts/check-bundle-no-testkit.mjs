#!/usr/bin/env node
// Asserts that no production or native build output references the Test_Kit
// (libs/frontend/shared/testing). PL-001 task 13.3, Requirement 30.3.
//
// Usage: node tools/scripts/check-bundle-no-testkit.mjs <dir> [<dir> ...]
// Typical dirs: web dist, Capacitor web assets, Electron package output.
// Exit codes: 0 clean, 1 references found, 2 usage error or unreadable directory.
//
// Limitation: minified bundles may mangle local symbol names. Path strings,
// the package alias and source maps still reveal most leaks, and exported
// names survive in many cases. Treat a clean result as strong evidence only.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Path and alias markers. Backslash and forward slash variants are both matched. */
export const PATH_PATTERNS = [
  /libs[\\/]+frontend[\\/]+shared[\\/]+testing/,
  /@pantryloop\/frontend\/shared\/testing/,
  /shared[\\/]+testing[\\/]+src[\\/]/,
];

/** Distinctive exported names of the Test_Kit, matched on identifier boundaries. */
export const SYMBOLS = [
  "createMockGateway",
  "MockGateway",
  "FakeAuthAdapter",
  "createFakeAuthAdapter",
  "createFakePlatformPorts",
  "FakePlatformPorts",
  "FakeSecureStorage",
  "FakePlatformDetection",
  "FakePushReadiness",
  "FakeExternalLinks",
  "createFakeClock",
  "createIdGenerator",
  "FAKE_CLOCK_START",
  "expectNoAxeViolations",
  "renderUnderPseudoLocale",
  "assertNoClippingOrOverlap",
  "expectNoClippingUnderPseudoLocale",
  "STABLE_ERROR_CODES",
  "SUCCESS_FIXTURES",
  "ERROR_FIXTURES",
  "ALL_FIXTURES",
  "MOCK_VALID_PASSWORD",
  "MOCK_VALID_EMAIL",
  "FIXTURE_USER_ID",
  "FIXTURE_ORG_ID_DONOR",
  "FIXTURE_ORG_ID_NGO",
];

const SYMBOL_PATTERNS = SYMBOLS.map((name) => ({
  name,
  re: new RegExp(
    `(?<![A-Za-z0-9_$])${name.replace(/\$/g, "\\$")}(?![A-Za-z0-9_$])`,
  ),
}));

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

/**
 * Scan one directory. Every file is read as latin1 so binary packages
 * (for example asar archives) are searched too.
 * @returns {{file: string, kind: "path"|"symbol", match: string}[]}
 */
export function scanDirectory(dir) {
  const root = resolve(dir);
  if (!statSync(root).isDirectory()) throw new Error(`Not a directory: ${dir}`);
  const findings = [];
  for (const file of walk(root)) {
    const rel = relative(root, file).split("\\").join("/");
    const text = readFileSync(file, "latin1");
    // The file name itself can also leak the kit (for example a copied chunk).
    for (const re of PATH_PATTERNS) {
      const hit = re.exec(text) ?? re.exec(rel);
      if (hit) findings.push({ file: rel, kind: "path", match: hit[0] });
    }
    for (const { name, re } of SYMBOL_PATTERNS) {
      if (re.test(text))
        findings.push({ file: rel, kind: "symbol", match: name });
    }
  }
  return findings;
}

export function main(argv) {
  const dirs = argv.filter((a) => !a.startsWith("--"));
  if (dirs.length === 0) {
    console.error(
      "Usage: check-bundle-no-testkit.mjs <dir> [<dir> ...]  (web dist, Capacitor web assets, Electron package)",
    );
    return 2;
  }
  let failed = false;
  for (const dir of dirs) {
    let findings;
    try {
      findings = scanDirectory(dir);
    } catch (error) {
      console.error(`ERROR ${dir}: ${error.message}`);
      return 2;
    }
    if (findings.length === 0) {
      console.log(`OK   ${dir}: no Test_Kit references`);
    } else {
      failed = true;
      console.error(`FAIL ${dir}: ${findings.length} Test_Kit reference(s)`);
      for (const f of findings)
        console.error(`  ${f.file} [${f.kind}] ${f.match}`);
    }
  }
  return failed ? 1 : 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main(process.argv.slice(2));
}
