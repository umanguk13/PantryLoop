import assert from "node:assert/strict";
import pg from "pg";

// Shared helpers for the database integration tests (PL-003 task 3.4).
//
// Gate: the tests run only when both ORGANIZATION_DATABASE_URL (organization_rt) and
// ORGANIZATION_MIGRATION_DATABASE_URL (organization_mig) are set in the process environment.
// Node does not read .env by itself. Example for the local Compose container on host port 55433:
//   $env:ORGANIZATION_DATABASE_URL='postgresql://organization_rt:<pw>@localhost:55433/pantryloop?schema=organization'
//   $env:ORGANIZATION_MIGRATION_DATABASE_URL='postgresql://organization_mig:<pw>@localhost:55433/pantryloop?schema=organization'
// Local only: the helper refuses any host other than localhost, 127.0.0.1 or ::1.

export type DbClient = InstanceType<typeof pg.Client>;
export const INSUFFICIENT_PRIVILEGE = "42501";
export const UNIQUE_VIOLATION = "23505";

export const RT_URL = process.env["ORGANIZATION_DATABASE_URL"];
export const MIG_URL = process.env["ORGANIZATION_MIGRATION_DATABASE_URL"];

export const SKIP_REASON: string | false =
  RT_URL && MIG_URL
    ? false
    : "set ORGANIZATION_DATABASE_URL and ORGANIZATION_MIGRATION_DATABASE_URL to run the database integration tests";

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  assert.ok(
    ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host),
    `refusing to run integration tests against non-local host ${host}`,
  );
}

/** pg ignores ?schema=; the roles' own search_path (organization, public) applies. */
function stripSchema(url: string): string {
  const u = new URL(url);
  u.searchParams.delete("schema");
  return u.toString();
}

export async function connect(url: string): Promise<DbClient> {
  assertLocal(url);
  const client = new pg.Client({ connectionString: stripSchema(url) });
  await client.connect();
  return client;
}

/** Runs a statement that must fail and returns its SQLSTATE. */
export async function sqlState(
  client: DbClient,
  sql: string,
  values?: unknown[],
): Promise<string> {
  try {
    await client.query(sql, values);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    assert.equal(
      typeof code,
      "string",
      `expected a database error, got ${String(error)}`,
    );
    return code as string;
  }
  assert.fail(`statement unexpectedly succeeded: ${sql}`);
}

export async function expectDenied(
  client: DbClient,
  sql: string,
): Promise<void> {
  assert.equal(await sqlState(client, sql), INSUFFICIENT_PRIVILEGE, sql);
}
