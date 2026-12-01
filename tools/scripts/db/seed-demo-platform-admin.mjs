#!/usr/bin/env node
// LOCAL / DEMO ONLY. Seeds ONE SYNTHETIC Platform_Admin into the organization schema (PL-003 task
// 11.2). It is NOT a production bootstrap: that mechanism is an open decision (OD-07) and stays
// unimplemented. FR-101 still holds: no public API grants PLATFORM_ADMIN.
//
// Refuses to run unless ALL of these hold:
//   - NODE_ENV, APP_ENV and ENVIRONMENT are not "production" or "prod" (any case)
//   - PANTRYLOOP_ALLOW_DEMO_SEED=1 is set explicitly
//   - the database host is localhost, 127.0.0.1 or ::1
//
// Usage: PANTRYLOOP_ALLOW_DEMO_SEED=1 node tools/scripts/db/seed-demo-platform-admin.mjs
// Env:   ORGANIZATION_MIGRATION_DATABASE_URL (shell or .env)
// The demo user id is fixed and synthetic. Create a matching auth user locally to sign in as it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadDotEnv, root } from "./common.mjs";

export const DEMO_PLATFORM_ADMIN_USER_ID =
  "00000000-0000-4000-8000-00000000d3a0";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Returns a refusal reason, or null when seeding is allowed. Pure so it can be unit tested. */
export function seedRefusal(env, databaseUrl) {
  for (const name of ["NODE_ENV", "APP_ENV", "ENVIRONMENT"]) {
    const value = (env[name] ?? "").trim().toLowerCase();
    if (value === "production" || value === "prod") {
      return `refusing to run: ${name} is ${value}. The demo Platform_Admin seed is local/demo only (OD-07).`;
    }
  }
  if (env.PANTRYLOOP_ALLOW_DEMO_SEED !== "1") {
    return "refusing to run: set PANTRYLOOP_ALLOW_DEMO_SEED=1 to confirm this is a local or demo database.";
  }
  if (!databaseUrl) {
    return "refusing to run: ORGANIZATION_MIGRATION_DATABASE_URL is not set.";
  }
  let host;
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    return "refusing to run: ORGANIZATION_MIGRATION_DATABASE_URL is not a valid URL.";
  }
  if (!LOCAL_HOSTS.has(host)) {
    return `refusing to run: database host ${host} is not local.`;
  }
  return null;
}

async function main() {
  loadDotEnv();
  const url = process.env.ORGANIZATION_MIGRATION_DATABASE_URL;
  const refusal = seedRefusal(process.env, url);
  if (refusal !== null) {
    console.error(refusal);
    process.exit(2);
  }
  const require = createRequire(import.meta.url);
  const pg = require("pg");
  const u = new URL(url);
  u.searchParams.delete("schema");
  const client = new pg.Client({ connectionString: u.toString() });
  await client.connect();
  try {
    const sql = readFileSync(
      join(root, "database", "organization", "seed-demo.sql"),
      "utf8",
    );
    await client.query(sql, [DEMO_PLATFORM_ADMIN_USER_ID]);
  } finally {
    await client.end();
  }
  console.log(
    `Seeded SYNTHETIC demo Platform_Admin ${DEMO_PLATFORM_ADMIN_USER_ID} (local/demo only).`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`demo seed failed: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exit(1);
  });
}
