import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

export type DbClient = InstanceType<typeof pg.Client>;
export const runtimeUrl = process.env["FULFILLMENT_DATABASE_URL"];
export const migrationUrl = process.env["FULFILLMENT_MIGRATION_DATABASE_URL"];
export const skipDatabase =
  runtimeUrl && migrationUrl
    ? false
    : "Set local FULFILLMENT_DATABASE_URL and FULFILLMENT_MIGRATION_DATABASE_URL to run PostgreSQL tests.";

export async function connect(url: string): Promise<DbClient> {
  const parsed = new URL(url);
  assert.ok(
    ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname),
    "Database tests require loopback.",
  );
  parsed.searchParams.delete("schema");
  const client = new pg.Client({ connectionString: parsed.toString() });
  await client.connect();
  return client;
}

export async function withTransaction(
  url: string,
  run: (client: DbClient) => Promise<void>,
): Promise<void> {
  const client = await connect(url);
  try {
    await client.query("BEGIN");
    await run(client);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
}

export async function expectSqlState(
  client: DbClient,
  expected: string,
  sql: string,
  values: unknown[] = [],
): Promise<void> {
  await client.query("SAVEPOINT expected_failure");
  try {
    await assert.rejects(
      client.query(sql, values),
      (error: unknown) =>
        error !== null &&
        typeof error === "object" &&
        "code" in error &&
        error.code === expected,
    );
  } finally {
    await client.query("ROLLBACK TO SAVEPOINT expected_failure");
    await client.query("RELEASE SAVEPOINT expected_failure");
  }
}

export async function insertFulfillment(
  client: DbClient,
  delivery = false,
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO fulfillment (
    id, reservation_id, donation_id, ngo_organization_id, donor_organization_id,
    fulfillment_mode, status, reserved_quantity, unit_code, updated_at
  ) VALUES ($1,$2,$3,$4,$5,$6,$7,10,'kg',now())`,
    [
      id,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      delivery ? "DELIVERY_PARTNER" : "NGO_SELF_PICKUP",
      delivery ? "TASK_OPEN" : "CREATED",
    ],
  );
  return id;
}
