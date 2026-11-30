// PL-001 task 44.7 (Requirements 22.6, 33.6). Runs Lighthouse against the production web build.
//   node tools/scripts/lighthouse-web.mjs installability   Blocking. Exits 1 when a PWA audit fails.
//   node tools/scripts/lighthouse-web.mjs performance      Report only (OD-F13). Exits 0 whatever the scores.
// The build in dist/apps/frontend/web/browser is served by the E2E static server, which answers
// /config.json with a mock Runtime_Config (PL_E2E_MOCK_CONFIG), as the Playwright routes do.
// Chrome comes from CHROME_PATH or the system install (Lighthouse's launcher finds it).
// Reports are written to coverage/lighthouse/.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const mode = process.argv[2];
if (mode !== "installability" && mode !== "performance") {
  console.error("usage: lighthouse-web.mjs <installability|performance>");
  process.exit(2);
}

const port = Number(process.env.PL_LIGHTHOUSE_PORT ?? 4310);
const origin = `http://127.0.0.1:${port}`;
const outDir = join(root, "coverage", "lighthouse");
mkdirSync(outDir, { recursive: true });

// Same shape as E2E_CONFIG in apps/frontend/e2e/src/support/mock-gateway-routes.ts.
const mockConfig = JSON.stringify({
  apiBaseUrl: origin,
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en", "gu", "hi"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
});

// Blocking audits (Lighthouse 11 `pwa` category). `installable-manifest` must exist and pass.
// The others are checked when the installed Lighthouse version reports them.
const REQUIRED = ["installable-manifest"];
const WHEN_PRESENT = [
  "service-worker",
  "splash-screen",
  "themed-omnibox",
  "maskable-icon",
];

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`${origin}/index.html`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`static server did not start on ${origin}`);
}

function runLighthouse(args, outputPath) {
  const bin = join(root, "node_modules", "lighthouse", "cli", "index.js");
  const result = spawnSync(
    process.execPath,
    [
      bin,
      `${origin}/`,
      "--output=json",
      `--output-path=${outputPath}`,
      "--quiet",
      "--chrome-flags=--headless=new --no-sandbox --disable-gpu",
      ...args,
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (result.status !== 0)
    throw new Error(`lighthouse exited with ${result.status}`);
  return JSON.parse(readFileSync(outputPath, "utf8"));
}

async function installability() {
  const file = join(outDir, "installability.json");
  const lhr = runLighthouse(["--only-categories=pwa"], file);
  const failures = [];
  for (const id of [...REQUIRED, ...WHEN_PRESENT]) {
    const audit = lhr.audits[id];
    if (audit === undefined) {
      if (REQUIRED.includes(id))
        failures.push(`${id}: audit missing from the report`);
      continue;
    }
    const verdict =
      audit.score === 1 ? "pass" : (audit.scoreDisplayMode ?? "fail");
    console.log(
      `${verdict.padEnd(14)} ${id}${audit.displayValue ? ` (${audit.displayValue})` : ""}`,
    );
    if (audit.score !== 1 && audit.scoreDisplayMode !== "notApplicable") {
      failures.push(`${id}: ${audit.title}`);
    }
  }
  // Lighthouse 11 has no service-worker audit, so check the worker files the build must ship.
  for (const path of ["ngsw-worker.js", "ngsw.json", "manifest.webmanifest"]) {
    const res = await fetch(`${origin}/${path}`);
    console.log(
      `${res.ok ? "pass" : "fail"}           served /${path} (${res.status})`,
    );
    if (!res.ok) failures.push(`/${path} not served (${res.status})`);
  }
  if (failures.length > 0) {
    console.error(`PWA installability failed:\n  ${failures.join("\n  ")}`);
    return 1;
  }
  console.log(`PWA installability passed. Report: ${file}`);
  return 0;
}

function performance() {
  const file = join(outDir, "performance.json");
  // Default Lighthouse settings are the mobile profile (Moto G Power emulation, simulated slow 4G).
  const lhr = runLighthouse(
    ["--only-categories=performance", "--form-factor=mobile"],
    file,
  );
  const ids = [
    "first-contentful-paint",
    "largest-contentful-paint",
    "total-blocking-time",
    "cumulative-layout-shift",
    "speed-index",
    "interactive",
    "total-byte-weight",
  ];
  const lines = [
    `Performance score: ${Math.round((lhr.categories.performance.score ?? 0) * 100)} (report only, OD-F13)`,
  ];
  for (const id of ids) {
    const a = lhr.audits[id];
    if (a !== undefined)
      lines.push(`${id}: ${a.displayValue ?? a.numericValue}`);
  }
  const summary = lines.join("\n");
  console.log(summary);
  writeFileSync(join(outDir, "performance-summary.txt"), `${summary}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    writeFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Lighthouse mobile performance (non-blocking)\n\n\`\`\`\n${summary}\n\`\`\`\n`,
      { flag: "a" },
    );
  }
  return 0;
}

const server = spawn(process.execPath, ["static-server.mjs"], {
  cwd: join(root, "apps", "frontend", "e2e"),
  env: {
    ...process.env,
    PL_E2E_PORT: String(port),
    PL_E2E_MOCK_CONFIG: mockConfig,
  },
  stdio: "ignore",
});
let code = 1;
try {
  await waitForServer();
  code = mode === "installability" ? await installability() : performance();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
} finally {
  server.kill();
}
process.exit(code);
