// Shared helpers for the database scripts (PL-000 task 16).
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

/** Load .env without overriding variables already set in the shell. */
export function loadDotEnv() {
  const envFile = join(root, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}

/** Domain names of the Node services that own a Prisma baseline, e.g. "donation". */
export function nodeServices() {
  const dir = join(root, "apps", "services");
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.endsWith("-service"))
    .map((e) => e.name.slice(0, -"-service".length))
    .filter((name) =>
      existsSync(join(dir, `${name}-service`, "prisma.config.ts")),
    )
    .sort();
}

export const serviceDir = (service) =>
  join(root, "apps", "services", `${service}-service`);

const require = createRequire(import.meta.url);
const prismaCli = join(
  dirname(require.resolve("prisma/package.json")),
  "build",
  "index.js",
);

/**
 * Run the pinned Prisma CLI for one service. The migration URL is passed through the child
 * environment only, never on the command line. Output is inherited.
 */
export function runPrisma(service, args, migrationUrl) {
  const result = spawnSync(process.execPath, [prismaCli, ...args], {
    cwd: serviceDir(service),
    stdio: "inherit",
    env: {
      ...process.env,
      [`${service.toUpperCase()}_MIGRATION_DATABASE_URL`]: migrationUrl,
      // Keep the CLI quiet and offline: no telemetry or update checks in CI.
      CHECKPOINT_DISABLE: "1",
      PRISMA_HIDE_UPDATE_MESSAGE: "1",
    },
  });
  return result.status ?? 1;
}
