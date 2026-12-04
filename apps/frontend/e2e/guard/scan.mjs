// Scanner behind the E2E secret guard (PL-001 task 42.5, Requirement 31.6, NFR-6). It reports
// real-looking credentials, real endpoints and hard-coded token literals in E2E sources and in the
// Test_Kit. It reads files only; it never prints a matched secret in full.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SKIP_DIRS = new Set([
  "node_modules",
  "coverage",
  "dist",
  "test-results",
  "playwright-report",
  "guard",
]);
const SOURCE_EXT = /\.(?:ts|mts|cts|js|mjs|cjs|json)$/;

/** Hosts a test may name: loopback and reserved example/invalid/test names (RFC 2606, RFC 6761). */
export function isAllowedHost(host) {
  const h = host.toLowerCase();
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "[::1]" ||
    h === "example.com" ||
    h === "example.org" ||
    h === "example.net" ||
    /\.(?:invalid|example|test|localhost)$/.test(h)
  );
}

/** Values a Test_Kit fixture may hold when it must be a literal: obviously synthetic. */
const SYNTHETIC_LITERAL = /^(?:fixture|fake|dummy|test)-[a-z0-9-]+$/;
const KNOWN_FIXTURE_LITERALS = new Set(["correct-horse-battery"]);

const RULES = [
  {
    id: "jwt-like",
    pattern: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/,
  },
  {
    id: "supabase-host",
    pattern: /[a-z0-9-]+\.supabase\.(?:co|com|in|net)\b/i,
  },
  {
    id: "supabase-key-name",
    pattern:
      /\b(?:service_role|sb_secret_|sb_publishable_|SUPABASE_(?:SERVICE_ROLE|ANON)_KEY)/i,
  },
  {
    id: "cloud-or-private-key",
    pattern:
      /AKIA[0-9A-Z]{16}|sk_live_[A-Za-z0-9]+|-----BEGIN [A-Z ]*PRIVATE KEY-----|ghp_[A-Za-z0-9]{20,}/,
  },
  {
    id: "opaque-long-literal",
    pattern: /(["'`])[A-Za-z0-9+/_=-]{40,}\1/,
  },
  {
    id: "real-env-read",
    pattern:
      /process\.env(?:\.|\[\s*["'`])(?:[A-Z_]*SUPABASE[A-Z_]*|[A-Z_]*API_BASE_URL|[A-Z_]*GATEWAY[A-Z_]*|[A-Z_]*SECRET[A-Z_]*|[A-Z_]*TOKEN[A-Z_]*)/,
  },
];

const URL_PATTERN = /\b(?:https?|wss?):\/\/([^\s/"'`:?#$\\]+)/gi;
const NAMED_LITERAL =
  /\b[\w$]*(?:token|secret|api_?key|password|jwt|credential)(?!type\b)[\w$]*["']?\s*[:=]\s*(["'`])([^"'`$\n]+)\1/gi;

/**
 * @param {string} text file contents
 * @param {{ allowSyntheticLiterals: boolean }} options true for Test_Kit non-test sources, where a
 *   `fixture-*` literal is permitted. E2E sources never allow a literal credential.
 * @returns {{ rule: string; line: number }[]}
 */
export function scanText(text, options) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const at = index + 1;
    for (const rule of RULES) {
      if (rule.pattern.test(line)) findings.push({ rule: rule.id, line: at });
    }
    for (const match of line.matchAll(URL_PATTERN)) {
      if (!isAllowedHost(match[1]))
        findings.push({ rule: "real-endpoint", line: at });
    }
    for (const match of line.matchAll(NAMED_LITERAL)) {
      const value = match[2];
      const allowed =
        options.allowSyntheticLiterals &&
        (SYNTHETIC_LITERAL.test(value) || KNOWN_FIXTURE_LITERALS.has(value));
      if (!allowed)
        findings.push({ rule: "fixed-credential-literal", line: at });
    }
  });
  return findings;
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (SOURCE_EXT.test(name)) yield full;
  }
}

/**
 * @param {string} root repository root
 * @returns {{ file: string; rule: string; line: number }[]}
 */
export function scanRepository(root) {
  const targets = [
    { dir: join(root, "apps", "frontend", "e2e"), testKit: false },
    {
      dir: join(root, "libs", "frontend", "shared", "testing", "src"),
      testKit: true,
    },
  ];
  const out = [];
  for (const { dir, testKit } of targets) {
    for (const file of walk(dir)) {
      const isUnitTest = testKit && /\.test\.ts$/.test(file);
      const text = readFileSync(file, "utf8");
      // Unit tests of the kit may use short stubs such as "Bearer t"; every other rule applies.
      const findings = scanText(text, {
        allowSyntheticLiterals: testKit,
      }).filter((f) => !(isUnitTest && f.rule === "fixed-credential-literal"));
      for (const f of findings)
        out.push({
          file: relative(root, file).split(sep).join("/"),
          ...f,
        });
    }
  }
  return out;
}
