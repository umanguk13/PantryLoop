// Capacitor smoke check (PL-001 task 40.8, Requirements 25.3 to 25.5, 25.8, 32.1).
//
// Run through `nx run mobile:smoke`, which first builds `web:build:production-native`.
// The script then:
//   1. fingerprints the committed native projects (tracked and untracked-but-not-ignored files),
//   2. runs `cap sync`,
//   3. fingerprints them again and fails on any difference ("no uncommitted drift"),
//   4. checks the synced native configuration against Requirements 25.3 to 25.5,
//   5. checks the web assets copied into both native projects contain no Service_Worker
//      registration (Requirement 25.8).
// The fingerprint is a content hash, not `git status`, so it also works while the native projects
// are still untracked (nothing to compare against in git yet). Once they are committed, the same
// check equals "git status is unchanged by cap sync".
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mobileDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(mobileDir, "../../..");
const distDir = join(repoRoot, "dist/apps/frontend/web/browser");

const androidManifest = "android/app/src/main/AndroidManifest.xml";
const androidAssets = "android/app/src/main/assets/public";
const androidConfig = "android/app/src/main/assets/capacitor.config.json";
const iosPlist = "ios/App/App/Info.plist";
const iosAssets = "ios/App/App/public";
const iosConfig = "ios/App/App/capacitor.config.json";

// Keep in step with src/native-projects.test.ts (permissions the delivered adapters require).
const ALLOWED_ANDROID_PERMISSIONS = [
  "android.permission.INTERNET",
  "android.permission.ACCESS_NETWORK_STATE",
  "android.permission.CAMERA",
  "android.permission.ACCESS_COARSE_LOCATION",
  "android.permission.ACCESS_FINE_LOCATION",
  "android.permission.POST_NOTIFICATIONS",
];
const ALLOWED_IOS_USAGE_KEYS = [
  "NSCameraUsageDescription",
  "NSLocationWhenInUseUsageDescription",
];
const GENERIC_HOSTNAMES = ["localhost", "127.0.0.1", "0.0.0.0", "::1", ""];
const SERVICE_WORKER_FILES = [
  "ngsw-worker.js",
  "ngsw.json",
  "safety-worker.js",
  "worker-basic.min.js",
];

const failures = [];
const fail = (message) => failures.push(message);
const note = (message) => console.log(`  ${message}`);

function run(command, args, cwd) {
  // shell is required on Windows to resolve pnpm.cmd; arguments here are fixed literals.
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  return result;
}

function git(args) {
  const result = run("git", args, mobileDir);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

/** Relative paths of native-project files that are not git-ignored (tracked or untracked). */
function listCommittable() {
  return git([
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "android",
    "ios",
  ])
    .split("\0")
    .filter(Boolean)
    .filter((path) => existsSync(join(mobileDir, path)))
    .sort();
}

function fingerprint() {
  const map = new Map();
  for (const path of listCommittable()) {
    const digest = createHash("sha256")
      .update(readFileSync(join(mobileDir, path)))
      .digest("hex");
    map.set(path, digest);
  }
  return map;
}

function diffFingerprints(before, after) {
  const changes = [];
  for (const [path, digest] of after) {
    if (!before.has(path)) changes.push(`added: ${path}`);
    else if (before.get(path) !== digest) changes.push(`modified: ${path}`);
  }
  for (const path of before.keys()) {
    if (!after.has(path)) changes.push(`removed: ${path}`);
  }
  return changes;
}

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

function readJson(path) {
  return JSON.parse(readFileSync(join(mobileDir, path), "utf8"));
}

function checkCapacitorConfig(path) {
  if (!existsSync(join(mobileDir, path))) {
    fail(`${path} was not produced by cap sync`);
    return;
  }
  const server = readJson(path).server ?? {};
  if ("url" in server) fail(`${path}: server.url must not be set (25.3)`);
  const hostname = String(server.hostname ?? "");
  if (GENERIC_HOSTNAMES.includes(hostname.toLowerCase())) {
    fail(`${path}: server.hostname "${hostname}" is empty or generic (25.3)`);
  }
  if (server.cleartext !== false) {
    fail(`${path}: server.cleartext must be false (25.3)`);
  }
  const allow = server.allowNavigation ?? [];
  if (!Array.isArray(allow) || allow.length > 1) {
    fail(
      `${path}: server.allowNavigation must be empty or only the Gateway origin (25.3)`,
    );
  }
}

function checkAndroidManifest() {
  const manifest = readFileSync(join(mobileDir, androidManifest), "utf8");
  if (!/android:allowBackup="false"/.test(manifest)) {
    fail("AndroidManifest: android:allowBackup must be false (25.4)");
  }
  if (!/android:usesCleartextTraffic="false"/.test(manifest)) {
    fail("AndroidManifest: android:usesCleartextTraffic must be false (25.4)");
  }
  const declared = [
    ...manifest.matchAll(/<uses-permission\s+android:name="([^"]+)"/g),
  ].map((m) => m[1]);
  for (const permission of declared) {
    if (!ALLOWED_ANDROID_PERMISSIONS.includes(permission)) {
      fail(`AndroidManifest: unexpected permission ${permission} (25.4)`);
    }
  }
}

function checkIosPlist() {
  const plist = readFileSync(join(mobileDir, iosPlist), "utf8");
  if (
    !/<key>NSAppTransportSecurity<\/key>\s*<dict>\s*<key>NSAllowsArbitraryLoads<\/key>\s*<false\s*\/>/.test(
      plist,
    )
  ) {
    fail("Info.plist: App Transport Security must be enabled (25.5)");
  }
  if (/<key>NSExceptionAllowsInsecureHTTPLoads<\/key>\s*<true/.test(plist)) {
    fail("Info.plist: insecure HTTP exception present (25.5)");
  }
  const keys = [...plist.matchAll(/<key>(NS\w+UsageDescription)<\/key>/g)].map(
    (m) => m[1],
  );
  for (const key of keys) {
    if (!ALLOWED_IOS_USAGE_KEYS.includes(key)) {
      fail(`Info.plist: unexpected usage description ${key} (25.5)`);
    }
  }
}

function checkNoServiceWorker(assetsDir) {
  const dir = join(mobileDir, assetsDir);
  if (!existsSync(dir)) {
    fail(`${assetsDir} is missing after cap sync`);
    return;
  }
  const files = walk(dir);
  for (const file of files) {
    const name = file.split(/[\\/]/).pop();
    if (SERVICE_WORKER_FILES.includes(name)) {
      fail(`${assetsDir}: contains Service_Worker file ${name} (25.8)`);
    }
  }
  const index = readFileSync(join(dir, "index.html"), "utf8");
  if (/serviceWorker|ngsw|registerSW/.test(index)) {
    fail(`${assetsDir}/index.html references a Service_Worker (25.8)`);
  }
  // The Angular runtime always ships its service-worker code, so scan the build flag rather
  // than the string "serviceWorker": the native build must set serviceWorkerEnabled to false
  // (minified as !1) and the target to capacitor.
  const flags = files
    .filter((f) => f.endsWith(".js"))
    .map((f) => readFileSync(f, "utf8"))
    .flatMap((text) => [
      ...text.matchAll(
        /serviceWorkerEnabled:(!0|!1|true|false),[^}]*?platformTarget:"(\w+)"/g,
      ),
    ]);
  if (flags.length !== 1) {
    fail(
      `${assetsDir}: expected exactly one build-flag block, found ${flags.length} (25.8)`,
    );
  } else if (
    !["!1", "false"].includes(flags[0][1]) ||
    flags[0][2] !== "capacitor"
  ) {
    fail(
      `${assetsDir}: build flags are serviceWorkerEnabled=${flags[0][1]} platformTarget=${flags[0][2]}, expected disabled/capacitor (25.8)`,
    );
  }
  // Assets must be the production-native build output, not a stale or web production copy.
  const distIndex = join(distDir, "index.html");
  if (existsSync(distIndex) && readFileSync(distIndex, "utf8") !== index) {
    fail(`${assetsDir}/index.html differs from the production-native build`);
  }
}

console.log("Capacitor smoke check");
if (!existsSync(join(distDir, "index.html"))) {
  console.error(
    `Missing ${relative(repoRoot, distDir)}. Run nx run web:build:production-native first (nx run mobile:smoke does).`,
  );
  process.exit(1);
}

const before = fingerprint();
note(`fingerprinted ${before.size} committable native files`);
const tracked = git(["ls-files", "--", "android", "ios"]).trim();
if (!tracked) {
  note(
    "native projects are not tracked in git yet: comparing content hashes of non-ignored files",
  );
}

const sync = run("pnpm", ["exec", "cap", "sync"], mobileDir);
if (sync.status !== 0) {
  console.error(sync.stdout);
  console.error(sync.stderr);
  console.error("cap sync failed");
  process.exit(1);
}
note("cap sync completed");

const changes = diffFingerprints(before, fingerprint());
for (const change of changes)
  fail(`cap sync changed committed file, ${change}`);
if (tracked) {
  const status = git(["status", "--porcelain", "--", "android", "ios"]);
  note(`git status of native projects:\n${status || "    (clean)"}`);
}

checkCapacitorConfig(androidConfig);
checkCapacitorConfig(iosConfig);
checkAndroidManifest();
checkIosPlist();
checkNoServiceWorker(androidAssets);
checkNoServiceWorker(iosAssets);

if (failures.length > 0) {
  console.error("\nFAILED:");
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}
console.log("PASSED: no sync drift, native config and assets are compliant");
