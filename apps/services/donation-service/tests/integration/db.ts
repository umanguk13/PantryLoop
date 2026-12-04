// Shared helper for the donation-service database integration tests (PL-004 task 3.4).
// Connects over TCP to the local Docker Compose PostgreSQL container as the real donation_rt,
// donation_mig and organization_* roles. Local container only: any non-loopback host is refused.
// Passwords come from the environment or the git-ignored root .env (same names as .env.example).
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number | null;
}
export interface PgClient {
  connect(): Promise<void>;
  query(sql: string, values?: unknown[]): Promise<QueryResult>;
  end(): Promise<void>;
}
interface PgModule {
  Client: new (config: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
  }) => PgClient;
}

// `pg` ships no types and is resolved from the workspace root, so load it without a static import.
const pg = createRequire(import.meta.url)("pg") as PgModule;

const rootEnv = fileURLToPath(new URL("../../../../../.env", import.meta.url));
if (existsSync(rootEnv)) {
  try {
    process.loadEnvFile(rootEnv); // does not override variables that are already set
  } catch {
    // an unreadable .env falls back to the defaults below
  }
}

const LOCAL_DEFAULT_PASSWORD = {
  rt: "local-dev-only-rt-change-me",
  mig: "local-dev-only-mig-change-me",
} as const;

export const host = "127.0.0.1";
export const port = Number(process.env["POSTGRES_PORT"] ?? 5432);
export const database = process.env["POSTGRES_DB"] ?? "pantryloop";

export const INSUFFICIENT_PRIVILEGE = "42501";

export type Role =
  "donation_rt" | "donation_mig" | "organization_rt" | "organization_mig";

function passwordFor(role: Role): string {
  const [service, kind] = role.split("_") as [string, "rt" | "mig"];
  return (
    process.env[`${service.toUpperCase()}_${kind.toUpperCase()}_PASSWORD`] ??
    LOCAL_DEFAULT_PASSWORD[kind]
  );
}

export async function connectAs(role: Role): Promise<PgClient> {
  const client = new pg.Client({
    host,
    port,
    database,
    user: role,
    password: passwordFor(role),
  });
  await client.connect();
  return client;
}

/** SQLSTATE of the error thrown by `sql`, or null when it succeeded. Always rolls back. */
export async function sqlstateOf(
  client: PgClient,
  sql: string,
  values?: unknown[],
): Promise<string | null> {
  await client.query("BEGIN");
  try {
    await client.query(sql, values);
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  } finally {
    await client.query("ROLLBACK");
  }
}

export const donorOrganizationId = "00000000-0000-4000-8000-0000000000a4";

export const insertDonationSql = (id: string): string =>
  `INSERT INTO donation.donation (id, donor_organization_id, food_name, created_by_user_id, updated_at)
   VALUES ('${id}', '${donorOrganizationId}', 'integration-test', 'it-user', now())`;
