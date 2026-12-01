/**
 * Prisma client factory for organization-service (DO-002).
 *
 * The service connects ONLY with the runtime role from ORGANIZATION_DATABASE_URL (SELECT, INSERT,
 * UPDATE, DELETE where granted, no DDL). The migration role URL (ORGANIZATION_MIGRATION_DATABASE_URL)
 * is used by the Prisma CLI alone and is refused here. Connection strings are never logged or put
 * in error messages.
 *
 * The client is generated into src/generated/prisma by `prisma generate` (git-ignored).
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../../generated/prisma/client.ts";

export type { PrismaClient };

/** Database schema owned by this service. */
export const ORGANIZATION_DB_SCHEMA = "organization";

/** Role names are fixed by the PL-000 baseline: `organization_rt` (runtime), `organization_mig` (migration). */
const MIGRATION_ROLE = "organization_mig";

export class DatabaseConfigError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "DatabaseConfigError";
  }
}

/**
 * Validate the runtime connection string without echoing it.
 * @throws DatabaseConfigError when it is missing, malformed, or uses the migration role.
 */
export function assertRuntimeDatabaseUrl(
  databaseUrl: string | undefined,
): string {
  if (databaseUrl === undefined || databaseUrl.length === 0) {
    throw new DatabaseConfigError("ORGANIZATION_DATABASE_URL is not set");
  }
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new DatabaseConfigError(
      "ORGANIZATION_DATABASE_URL is not a valid URL",
    );
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new DatabaseConfigError(
      "ORGANIZATION_DATABASE_URL must be a postgresql URL",
    );
  }
  if (decodeURIComponent(url.username) === MIGRATION_ROLE) {
    throw new DatabaseConfigError(
      "ORGANIZATION_DATABASE_URL must use the runtime role, not the migration role",
    );
  }
  return databaseUrl;
}

export interface CreatePrismaClientOptions {
  /** Value of ORGANIZATION_DATABASE_URL (runtime role). */
  readonly databaseUrl: string | undefined;
}

/** Create the one PrismaClient for the process. Call once at startup and close on shutdown. */
export function createPrismaClient(
  options: CreatePrismaClientOptions,
): PrismaClient {
  const connectionString = assertRuntimeDatabaseUrl(options.databaseUrl);
  const adapter = new PrismaPg(
    { connectionString },
    { schema: ORGANIZATION_DB_SCHEMA },
  );
  return new PrismaClient({ adapter });
}
