#!/usr/bin/env node
// PL-004 task 17.6, AC-036 (tech.md, security.md Secrets).
// Fails when apps/services/donation-service (src, prisma migrations, tests, config) holds a real
// secret or a cloud provisioning artifact. Follows the frontend-secret-scan.mjs pattern.
// Exit 0: clean. Exit 1: a match was found. Findings print rule, file and line only, never the text.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CONTENT_RULES = [
  {
    id: "aws-access-key-id",
    pattern: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[A-Z0-9]{16}\b/,
  },
  {
    id: "aws-secret-access-key",
    pattern:
      /aws_?secret_?access_?key["']?\s*[:=]\s*["']?[A-Za-z0-9/+=]{40}\b/i,
  },
  {
    id: "private-key-header",
    pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
  },
  {
    // Three base64url segments, header and payload starting with a JSON object ("eyJ").
    id: "jwt",
    pattern:
      /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  },
  {
    // A service-role name assigned a literal value. Mentioning the name alone is allowed, and so is
    // an obvious placeholder (value containing test, example, placeholder, dummy, fake, changeme).
    id: "service-role-key-literal",
    pattern:
      /service[_-]?role(?:[_-]?key)?["']?\s*[:=]\s*["'`](?![^"'`]*(?:test|example|placeholder|dummy|fake|changeme))[A-Za-z0-9._\-/+=]{20,}["'`]/i,
  },
  { id: "supabase-secret-key", pattern: /\bsb_secret_[A-Za-z0-9_-]{16,}/ },
  {
    id: "provisioning-cloudformation",
    pattern: /AWSTemplateFormatVersion|\bType:\s*["']?AWS::[A-Za-z0-9]+::/,
  },
  {
    id: "provisioning-terraform",
    pattern: /^\s*(?:resource|provider)\s+"(?:aws|google|azurerm)[a-z_0-9]*"/,
  },
  {
    id: "provisioning-cdk-pulumi",
    pattern:
      /\b(?:aws-cdk-lib|@aws-cdk\/|@pulumi\/|from\s+aws_cdk|from\s+pulumi)\b/,
  },
];

// Provisioning files are rejected by name regardless of content.
export const FILENAME_RULES = [
  {
    id: "provisioning-file-terraform",
    pattern: /\.(?:tf|tfvars|tfstate)(?:\.json)?$/i,
  },
  { id: "provisioning-file-pulumi", pattern: /^Pulumi(?:\.[^/]+)?\.ya?ml$/ },
  { id: "provisioning-file-cdk", pattern: /^cdk(?:\.context)?\.json$/ },
  {
    id: "provisioning-file-cloudformation",
    pattern: /\.template\.(?:json|ya?ml)$/i,
  },
  {
    id: "provisioning-file-serverless",
    pattern: /^serverless\.(?:ya?ml|json|ts)$/i,
  },
  { id: "private-key-file", pattern: /\.(?:pem|key|p12|pfx|jks)$/i },
  { id: "env-file", pattern: /^\.env(?:\.(?!example$).+)?$/ },
];

export const DEFAULT_TARGETS = ["apps/services/donation-service"];

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "coverage",
  ".nx",
  "generated",
  ".turbo",
]);
const TEXT_EXT =
  /\.(?:ts|js|mjs|cjs|json|ya?ml|sql|prisma|md|txt|env|sh|ps1|toml|properties|xml|tf|tfvars|tfstate)$|(?:^|\/)Dockerfile$/i;
const MAX_BYTES = 5 * 1024 * 1024;

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(full);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

export function scanText(text) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const rule of CONTENT_RULES) {
      if (rule.pattern.test(line)) hits.push({ rule: rule.id, line: i + 1 });
    }
  });
  return hits;
}

export function scanFileName(name) {
  return FILENAME_RULES.filter((r) => r.pattern.test(name)).map((r) => ({
    rule: r.id,
    line: 0,
  }));
}

export function scanDirectory(dir) {
  const findings = [];
  let files = 0;
  for (const file of walk(dir)) {
    files += 1;
    for (const hit of scanFileName(basename(file)))
      findings.push({ file, ...hit });
    if (!TEXT_EXT.test(file.replaceAll("\\", "/"))) continue;
    if (statSync(file).size > MAX_BYTES) continue;
    for (const hit of scanText(readFileSync(file, "utf8")))
      findings.push({ file, ...hit });
  }
  return { files, findings };
}

export function scanTargets(targets, root = process.cwd()) {
  const result = { scanned: [], missing: [], findings: [] };
  for (const target of targets) {
    const abs = resolve(root, target);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      result.missing.push(target);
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
  const result = scanTargets(args.length > 0 ? args : DEFAULT_TARGETS);
  for (const s of result.scanned)
    console.log(`SCANNED ${s.target}: ${s.files} files`);
  for (const m of result.missing)
    console.error(`MISSING ${m}: target directory not found.`);
  for (const f of result.findings) {
    console.error(`FOUND ${f.rule} in ${f.file}${f.line ? `:${f.line}` : ""}`);
  }
  if (result.findings.length > 0 || result.missing.length > 0) {
    console.error(
      `donation-secret-scan failed: ${result.findings.length} match(es), ${result.missing.length} missing target(s).`,
    );
    process.exit(1);
  }
  console.log(
    "donation-secret-scan: no secrets or provisioning artifacts found.",
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
