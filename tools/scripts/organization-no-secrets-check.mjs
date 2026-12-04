// PL-003 task 15.6 (AC-038, security.md Secrets, tech.md hosting). Fails when a real secret or a cloud
// provisioning artifact appears under organization-service (src, prisma/migrations, tests) or
// database/organization. Follows the rule-based approach of apps/frontend/e2e/guard/scan.mjs.
// It never reads .env files and never prints a matched value, only file, line and rule.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", ".nx"]);
const TEXT_EXT =
  /\.(?:ts|mts|cts|js|mjs|cjs|json|ya?ml|sql|prisma|md|sh|env|toml|txt)$/i;

/** Cloud provisioning artifacts by file name. */
const ARTIFACT_NAME =
  /(?:\.tf|\.tfvars|\.tfstate|\.bicep)$|^(?:cdk\.json|Pulumi(?:\.[\w-]+)?\.ya?ml|serverless\.ya?ml|samconfig\.toml|cloudformation[\w.-]*\.(?:ya?ml|json)|main\.tf)$/i;
/** A `.env` file is never opened, only reported by name if present in a scanned tree. */
const ENV_NAME = /^\.env(?:\..+)?$/;
const ENV_ALLOWED = /^\.env\.example$/;

/**
 * Explicit allowlist of test-only placeholder values. Each entry is an exact matched text for a
 * given rule, not a pattern. Add an entry only for a literal that is visibly synthetic.
 */
export const ALLOWLIST = [
  // Unsigned test token: header {"alg":"RS256"}, payload {"sub":"u"}, signature "sig" (internal-api.test.ts).
  { rule: "jwt-like", value: "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1In0.sig" },
  {
    rule: "url-password",
    value: "postgresql://runtime:test-only-password@localhost:5432/pantryloop",
  },
];

const RULES = [
  {
    id: "jwt-like",
    pattern: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/,
  },
  { id: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  {
    id: "aws-secret-key",
    pattern: /aws_secret_access_key\s*[:=]\s*["']?[A-Za-z0-9/+=]{40}/i,
  },
  { id: "private-key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  {
    id: "provider-token",
    pattern:
      /\b(?:sk_live_[A-Za-z0-9]+|ghp_[A-Za-z0-9]{20,}|sb_secret_[A-Za-z0-9_-]{10,})/,
  },
  {
    id: "supabase-host",
    pattern: /\b[a-z0-9-]+\.supabase\.(?:co|com|in|net)\b/i,
  },
  {
    id: "cloud-template",
    pattern:
      /AWSTemplateFormatVersion|\bresource\s+"aws_[a-z_]+"|\bprovider\s+"aws"|["'](?:aws-cdk-lib|@aws-cdk\/[\w-]+|@pulumi\/aws)["']|\bAWS::[A-Z][A-Za-z0-9]+::[A-Z][A-Za-z0-9]+/,
  },
  {
    id: "aws-hostname",
    pattern:
      /\b[a-z0-9-]+\.(?:rds|elb|execute-api)\.[a-z0-9-]+\.amazonaws\.com\b|\barn:aws:[a-z0-9-]+:[a-z0-9-]*:\d{12}:/i,
  },
];

const URL_WITH_PASSWORD =
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@"'`]+:([^\s@"'`]+)@([^\s/"'`:?#]+)[^\s"'`]*/gi;
const LOCAL_HOST =
  /^(?:localhost|127\.0\.0\.1|\[::1\]|postgres|rabbitmq|redis|[\w-]+\.(?:invalid|example|test|localhost)|example\.(?:com|org|net))$/i;

/** @returns {{ rule: string; line: number }[]} */
export function scanText(text, allowlist = ALLOWLIST) {
  const findings = [];
  const allowed = (rule, value) =>
    allowlist.some((a) => a.rule === rule && a.value === value);
  text.split(/\r?\n/).forEach((line, index) => {
    const at = index + 1;
    for (const rule of RULES) {
      const m = rule.pattern.exec(line);
      if (m && !allowed(rule.id, m[0]))
        findings.push({ rule: rule.id, line: at });
    }
    for (const m of line.matchAll(URL_WITH_PASSWORD)) {
      const password = m[1];
      const placeholder =
        /^(?:\$\{?[\w]+\}?|<[\w-]+>|\{\{[\w ]+\}\}|(?:test|fake|dummy|fixture|placeholder|changeme)[\w-]*|pw|p)$/i.test(
          password,
        );
      if (placeholder && LOCAL_HOST.test(m[2])) continue;
      if (!allowed("url-password", m[0]))
        findings.push({ rule: "url-password", line: at });
    }
  });
  return findings;
}

function* walk(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else yield full;
  }
}

export function targetsFor(root) {
  const svc = join(root, "apps", "services", "organization-service");
  return [
    join(svc, "src"),
    join(svc, "prisma", "migrations"),
    join(svc, "tests"),
    join(root, "database", "organization"),
  ];
}

/** @returns {{ file: string; rule: string; line: number }[]} */
export function scanRoot(
  root,
  targets = targetsFor(root),
  allowlist = ALLOWLIST,
) {
  const out = [];
  for (const dir of targets) {
    for (const file of walk(dir)) {
      const name = file.split(sep).pop();
      const rel = relative(root, file).split(sep).join("/");
      if (ENV_NAME.test(name)) {
        if (!ENV_ALLOWED.test(name))
          out.push({ file: rel, rule: "env-file", line: 0 });
        continue; // never read it
      }
      if (ARTIFACT_NAME.test(name)) {
        out.push({ file: rel, rule: "cloud-artifact-file", line: 0 });
        continue;
      }
      if (!TEXT_EXT.test(name)) continue;
      for (const f of scanText(readFileSync(file, "utf8"), allowlist))
        out.push({ file: rel, ...f });
    }
  }
  return out;
}

const here = dirname(fileURLToPath(import.meta.url));
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = process.argv[2] ?? join(here, "..", "..");
  const findings = scanRoot(root);
  if (findings.length > 0) {
    for (const f of findings) console.error(`${f.file}:${f.line} ${f.rule}`);
    console.error(
      `organization no-secrets check FAILED: ${findings.length} finding(s)`,
    );
    process.exit(1);
  }
  console.log(
    "organization no-secrets check passed: no secret or cloud artifact found",
  );
}
