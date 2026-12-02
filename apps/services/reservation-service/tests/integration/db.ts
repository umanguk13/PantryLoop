import assert from "node:assert/strict";
import pg from "pg";

// Shared helpers for the reservation database integration tests (PL-007 task 3.4).
//
// Gate: the tests run only when both RESERVATION_DATABASE_URL (reservation_rt) and
// RESERVATION_MIGRATION_DATABASE_URL (reservation_mig) are set in the process environment.
// Node does not read .env by itself. Example for the local Compose container on host port 5432:
//   $env:RESERVATION_DATABASE_URL='postgresql://reservation_rt:<pw>@localhost:5432/pantryloop?schema=reservation'
//   $env:RESERVATION_MIGRATION_DATABASE_URL='postgresql://reservation_mig:<pw>@localhost:5432/pantryloop?schema=reservation'
// Local only: the helper refuses any host other than localhost, 127.0.0.1 or ::1.

export type DbClient = InstanceType<typeof pg.Client>;
export const INSUFFICIENT_PRIVILEGE = "42501";
export const UNIQUE_VIOLATION = "23505";
export const CHECK_VIOLATION = "23514";

export const RT_URL = process.env["RESERVATION_DATABASE_URL"];
export const MIG_URL = process.env["RESERVATION_MIGRATION_DATABASE_URL"];

export const SKIP_REASON: string | false =
  RT_URL && MIG_URL
    ? false
    : "set RESERVATION_DATABASE_URL and RESERVATION_MIGRATION_DATABASE_URL to run the database integration tests";

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  assert.ok(
    ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host),
    `refusing to run integration tests against non-local host ${host}`,
  );
}

/** pg ignores ?schema=; the roles' own search_path applies. */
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

/** First row of a query, typed by the caller. `undefined` when there is no row. */
export async function queryOne<T extends object>(
  client: DbClient,
  sql: string,
  values?: unknown[],
): Promise<T | undefined> {
  const result = await client.query(sql, values);
  return result.rows[0] as T | undefined;
}

/** Runs a `SELECT count(*) AS n ...` query and returns the number. */
export async function countRows(
  client: DbClient,
  sql: string,
  ...values: unknown[]
): Promise<number> {
  const row = await queryOne<{ n: string | number }>(client, sql, values);
  assert.ok(row, "count query returned no row");
  return Number(row.n);
}

export async function expectDenied(
  client: DbClient,
  sql: string,
): Promise<void> {
  assert.equal(await sqlState(client, sql), INSUFFICIENT_PRIVILEGE, sql);
}
