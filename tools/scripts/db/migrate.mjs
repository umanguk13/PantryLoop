#!/usr/bin/env node
// Apply Prisma migrations (`prisma migrate deploy`) per service, as the service's migration role over
// a direct connection (PL-000 task 16). Forward-only: deploy never creates or resets anything.
//
// Usage: node tools/scripts/db/migrate.mjs [service ...]     (default: all seven Node services)
// Env:   <SERVICE>_MIGRATION_DATABASE_URL  (from the shell or .env), e.g.
//        postgresql://donation_mig:<password>@localhost:5432/pantryloop?schema=donation
import { loadDotEnv, nodeServices, runPrisma } from "./common.mjs";

loadDotEnv();

const all = nodeServices();
const requested = process.argv.slice(2);
const unknown = requested.filter((s) => !all.includes(s));
if (unknown.length > 0) {
  console.error(
    `Unknown service(s): ${unknown.join(", ")}. Known: ${all.join(", ")}`,
  );
  process.exit(2);
}
const services = requested.length > 0 ? requested : all;

const missing = services
  .map((s) => `${s.toUpperCase()}_MIGRATION_DATABASE_URL`)
  .filter((v) => !process.env[v]);
if (missing.length > 0) {
  console.error(
    `Missing environment variables (see .env.example): ${missing.join(", ")}`,
  );
  process.exit(2);
}

for (const service of services) {
  console.log(`> migrate ${service}`);
  const url = process.env[`${service.toUpperCase()}_MIGRATION_DATABASE_URL`];
  const status = runPrisma(service, ["migrate", "deploy"], url);
  if (status !== 0) {
    console.error(`Migration failed for ${service} (exit ${status})`);
    process.exit(status);
  }
}
console.log(`Migrations applied for: ${services.join(", ")}`);
