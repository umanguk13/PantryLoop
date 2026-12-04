#!/usr/bin/env node
// PL-001 task 44.8, Requirement 4.6. Scans built frontend outputs for secrets.
// Exit 0: clean or nothing to scan. Exit 1: a match was found.
// Findings print rule, file and line only, never the matched text.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const RULES = [
  {
    id: "service-role-key-name",
    pattern: /SERVICE_ROLE(?:_KEY)?|service[_-]role[_-]?key/i,
  },
  {
    id: "private-key-header",
    pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
  },
  {
    id: "bearer-token-literal",
    pattern: /Bearer\s+(?:[A-Za-z0-9\-._~+/]{20,}={0,2})/,
  },
  { id: "service-identity-name", pattern: /SERVICE_IDENTITY\w*/ },
];

const TEXT_EXT =
  /\.(?:js|mjs|cjs|map|html|css|json|webmanifest|txt|xml|properties|plist|ts|svg|asar-header)$/i;
const MAX_BYTES = 20 * 1024 * 1024;

export const DEFAULT_TARGETS = [
  "dist/apps/frontend/web",
  "apps/frontend/mobile/android/app/src/main/assets/public",
  "apps/frontend/mobile/ios/App/App/public",
  "dist/apps/frontend/desktop",
];

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

export function scanText(text) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      if (rule.pattern.test(line)) hits.push({ rule: rule.id, line: i + 1 });
    }
  });
  return hits;
}

export function scanDirectory(dir) {
  const findings = [];
  let files = 0;
  for (const file of walk(dir)) {
    // Packaged Electron archives may be binary; scan them as latin1 text.
    const isAsar = /\.asar$/i.test(file);
    if (!isAsar && !TEXT_EXT.test(file)) continue;
    if (statSync(file).size > MAX_BYTES) continue;
    files += 1;
    const text = readFileSync(file, isAsar ? "latin1" : "utf8");
    for (const hit of scanText(text)) findings.push({ file, ...hit });
  }
  return { files, findings };
}

export function scanTargets(targets, root = process.cwd()) {
  const result = { scanned: [], skipped: [], findings: [] };
  for (const target of targets) {
    const abs = resolve(root, target);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      result.skipped.push(target);
      continue;
    }
    const { files, findings } = scanDirectory(abs);
    result.scanned.push({ target, files });
    for (const f of findings) {
      result.findings.push({
        ...f,
        file: relative(root, f.file).replaceAll("\\", "/"),
      });
    }
  }
  return result;
}

function main() {
  const args = process.argv.slice(2);
  const targets = args.length > 0 ? args : DEFAULT_TARGETS;
  const result = scanTargets(targets);
  for (const t of result.skipped) {
    console.log(`SKIP ${t}: output not present (build it first to scan it).`);
  }
  for (const s of result.scanned) {
    console.log(`SCANNED ${s.target}: ${s.files} files`);
  }
  if (result.findings.length > 0) {
    for (const f of result.findings) {
      console.error(`FOUND ${f.rule} in ${f.file}:${f.line}`);
    }
    console.error(
      `frontend-secret-scan failed: ${result.findings.length} match(es).`,
    );
    process.exit(1);
  }
  if (result.scanned.length === 0) {
    console.log("frontend-secret-scan: no outputs present, nothing scanned.");
  } else {
    console.log("frontend-secret-scan: no secrets found.");
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
export const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
