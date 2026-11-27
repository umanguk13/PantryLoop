#!/usr/bin/env node
// Re-runnable database bootstrap (PL-000 task 15). Runs database/_shared/00-admin.sql, every
// database/<service>/bootstrap.sql, then 99-finalize.sql through psql inside the Compose postgres
// container, as the admin. Passwords come from the environment (or .env) and are passed to psql as
// environment variables only; they never appear in SQL files or command arguments.
//
// Usage: node tools/scripts/db/bootstrap.mjs
// Env:   POSTGRES_ADMIN_USER, POSTGRES_DB, <SERVICE>_RT_PASSWORD, <SERVICE>_MIG_PASSWORD
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const envFile = join(root, ".env");
if (existsSync(envFile)) {
  // Does not override variables already set in the shell.
  process.loadEnvFile(envFile);
}

const adminUser = process.env.POSTGRES_ADMIN_USER ?? "pantryloop_admin";
const database = process.env.POSTGRES_DB ?? "pantryloop";

const databaseDir = join(root, "database");
const services = readdirSync(databaseDir)
  .filter(
    (name) =>
      !name.startsWith("_") && statSync(join(databaseDir, name)).isDirectory(),
  )
  .sort();

const passwordVars = services.flatMap((s) => [
  `${s.toUpperCase()}_RT_PASSWORD`,
  `${s.toUpperCase()}_MIG_PASSWORD`,
]);
const missing = passwordVars.filter((v) => !process.env[v]);
if (missing.length > 0) {
  console.error(
    `Missing environment variables (see .env.example): ${missing.join(", ")}`,
  );
  process.exit(2);
}

// Bare "-e NAME" makes docker compose take the value from this process environment.
const envArgs = passwordVars.flatMap((v) => ["-e", v]);

function runSql(file, singleTransaction) {
  const args = [
    "compose",
    "exec",
    "-T",
    "-e",
    "PGOPTIONS=-c client_min_messages=warning",
    ...envArgs,
    "postgres",
    "psql",
    "-X",
    "-q",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    adminUser,
    "-d",
    database,
    ...(singleTransaction ? ["-1"] : []),
    "-f",
    `/database/${file}`,
  ];
  console.log(`> ${file}`);
  const result = spawnSync("docker", args, {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
  if (result.status !== 0) {
    console.error(
      `Bootstrap failed in ${file} (exit ${result.status ?? "signal"})`,
    );
    process.exit(result.status ?? 1);
  }
}

runSql("_shared/00-admin.sql", true);
for (const service of services) {
  runSql(`${service}/bootstrap.sql`, true);
}
runSql("_shared/99-finalize.sql", false);
console.log(`Bootstrap complete for: ${services.join(", ")}`);
