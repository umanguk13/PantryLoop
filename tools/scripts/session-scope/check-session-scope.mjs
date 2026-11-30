// PL-001 task 26.2, Requirement 12.3. Static convention check for Session_Scoped_State.
//
// Every `@Injectable` class file under libs/frontend and apps/frontend must declare one marker in
// a comment:
//   @holds-session-data  the service holds user or organization data. The file must register it
//                        with SessionScope (registerSessionScoped, sessionScopedSignal or
//                        SessionScope.register), or the check fails.
//   @no-session-data     the service holds none. Say why on the same comment.
// An unmarked service that uses ApiClient / API_CLIENT fetches user data and fails.
// Markers are per file. A file with several injectables must be honest for all of them.
// Limits: this is a convention check. It cannot prove a marker is true, and it does not see
// non-@Injectable classes such as DefaultAuthAdapter (covered by its runtime tests).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", ".angular"]);
const SKIP_FILE = /\.(test|spec)\.ts$/;

function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** Returns violation messages for one source file. Empty when it complies or has no injectable. */
export function checkSource(text) {
  const code = stripComments(text);
  if (!/@Injectable\s*\(/.test(code)) return [];
  const holds = /@holds-session-data\b/.test(text);
  const none = /@no-session-data\b/.test(text);
  const out = [];
  if (holds && none) {
    out.push("declares both @holds-session-data and @no-session-data");
  } else if (holds) {
    const registers =
      /\b(registerSessionScoped|sessionScopedSignal)\s*[(<]/.test(code) ||
      (/\bSessionScope\b/.test(code) && /\.register\s*\(/.test(code));
    if (!registers) {
      out.push(
        "declares @holds-session-data but never registers with SessionScope",
      );
    }
  } else if (!none) {
    if (/\b(API_CLIENT|ApiClient)\b/.test(code)) {
      out.push(
        "uses ApiClient without @holds-session-data or @no-session-data",
      );
    } else {
      out.push(
        "injectable has no @holds-session-data or @no-session-data marker",
      );
    }
  }
  return out;
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) yield* walk(full);
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".d.ts") &&
      !SKIP_FILE.test(name)
    )
      yield full;
  }
}

/** Scans roots. Returns `{ scanned, violations: [{file, message}] }`. */
export function scanRoots(roots, base = process.cwd()) {
  const violations = [];
  let scanned = 0;
  for (const root of roots) {
    const abs = resolve(base, root);
    try {
      statSync(abs);
    } catch {
      continue;
    }
    for (const file of walk(abs)) {
      const text = readFileSync(file, "utf8");
      const messages = checkSource(text);
      if (/@Injectable\s*\(/.test(stripComments(text))) scanned += 1;
      for (const message of messages) {
        violations.push({
          file: relative(base, file).replaceAll("\\", "/"),
          message,
        });
      }
    }
  }
  return { scanned, violations };
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const args = process.argv.slice(2);
  const roots = args.length > 0 ? args : ["libs/frontend", "apps/frontend"];
  const { scanned, violations } = scanRoots(
    roots,
    args.length > 0 ? process.cwd() : repoRoot,
  );
  for (const v of violations)
    console.error(`session-scope: ${v.file}: ${v.message}`);
  if (violations.length > 0) {
    console.error(
      `session-scope: ${violations.length} violation(s) in ${scanned} injectable file(s)`,
    );
    process.exit(1);
  }
  console.log(`session-scope: ok, ${scanned} injectable file(s) checked`);
}
