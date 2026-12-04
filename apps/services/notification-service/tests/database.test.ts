import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";

interface PgClient {
  connect(): Promise<void>;
  query(
    sql: string,
    values?: unknown[],
  ): Promise<{
    rows: Record<string, unknown>[];
    rowCount: number | null;
  }>;
  end(): Promise<void>;
}
const { Client } = createRequire(import.meta.url)("pg") as {
  Client: new (options: { connectionString: string }) => PgClient;
};

const runtimeUrl = process.env["PL009_TEST_DATABASE_URL"];
const migrationUrl = process.env["PL009_TEST_MIGRATION_DATABASE_URL"];
const skip =
  !runtimeUrl || !migrationUrl
    ? "requires an explicitly configured disposable notification database"
    : false;

function connectionString(url: string): string {
  const parsed = new URL(url);
  if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(parsed.hostname)) {
    throw new Error(
      "Database integration tests require a local disposable database.",
    );
  }
  parsed.searchParams.delete("schema");
  return parsed.toString();
}

function requiredUrl(value: string | undefined): string {
  if (!value) throw new Error("Disposable test database URL is required.");
  return connectionString(value);
}

test(
  "runtime and migration roles keep schema and audit boundaries",
  { skip },
  async () => {
    const runtime = new Client({ connectionString: requiredUrl(runtimeUrl) });
    const migration = new Client({
      connectionString: requiredUrl(migrationUrl),
    });
    try {
      await runtime.connect();
      await migration.connect();
      const privileges = await runtime.query(`
      SELECT current_user AS role,
        has_schema_privilege(current_user, 'notification', 'USAGE') AS own_usage,
        has_schema_privilege(current_user, 'notification', 'CREATE') AS own_create,
        has_schema_privilege(current_user, 'donation', 'USAGE') AS other_usage,
        has_table_privilege(current_user, 'notification.audit_event', 'INSERT') AS audit_insert,
        has_table_privilege(current_user, 'notification.audit_event', 'UPDATE') AS audit_update,
        has_table_privilege(current_user, 'notification.audit_event', 'DELETE') AS audit_delete
    `);
      assert.deepEqual(privileges.rows[0], {
        role: "notification_rt",
        own_usage: true,
        own_create: false,
        other_usage: false,
        audit_insert: true,
        audit_update: false,
        audit_delete: false,
      });
      const migrationPrivileges = await migration.query(`
      SELECT current_user AS role,
        has_schema_privilege(current_user, 'notification', 'CREATE') AS own_create,
        has_schema_privilege(current_user, 'donation', 'USAGE') AS other_usage
    `);
      assert.deepEqual(migrationPrivileges.rows[0], {
        role: "notification_mig",
        own_create: true,
        other_usage: false,
      });
      for (const schema of [
        "organization",
        "donation",
        "matching",
        "reservation",
        "fulfillment",
        "impact",
      ]) {
        for (const client of [runtime, migration]) {
          const result = await client.query(
            "SELECT has_schema_privilege(current_user, $1, 'USAGE') AS allowed",
            [schema],
          );
          assert.equal(result.rows[0]?.["allowed"], false);
        }
      }
    } finally {
      await runtime.end();
      await migration.end();
    }
  },
);

test(
  "database roles reject DDL, cross-schema reads, and audit modification",
  { skip },
  async () => {
    const runtime = new Client({ connectionString: requiredUrl(runtimeUrl) });
    const migration = new Client({
      connectionString: requiredUrl(migrationUrl),
    });
    try {
      await runtime.connect();
      await migration.connect();
      await runtime.query("BEGIN");
      for (const sql of [
        "CREATE TABLE notification.pl009_ddl_probe (id integer)",
        "SELECT 1 FROM donation.outbox LIMIT 1",
        "UPDATE notification.audit_event SET outcome = 'x' WHERE false",
        "DELETE FROM notification.audit_event WHERE false",
      ]) {
        await runtime.query("SAVEPOINT privilege_probe");
        await assert.rejects(runtime.query(sql), { code: "42501" });
        await runtime.query("ROLLBACK TO SAVEPOINT privilege_probe");
      }
      await runtime.query("ROLLBACK");
      await assert.rejects(
        migration.query("SELECT 1 FROM donation.outbox LIMIT 1"),
        { code: "42501" },
      );
    } finally {
      await runtime.end();
      await migration.end();
    }
  },
);

test(
  "preference ownership and uniqueness are enforced by PostgreSQL",
  { skip },
  async () => {
    const client = new Client({ connectionString: requiredUrl(runtimeUrl) });
    try {
      await client.connect();
      await client.query("BEGIN");
      const insert = `INSERT INTO notification.preference
      (user_id, organization_id, category, channel, enabled, updated_at)
      VALUES ($1, $2, 'SYSTEM', 'IN_APP', true, now())`;
      await client.query(insert, ["test-user", null]);
      await client.query(insert, [null, "test-organization"]);
      for (const [user, organization, code] of [
        ["test-user", null, "23505"],
        [null, "test-organization", "23505"],
        [null, null, "23514"],
        ["test-user", "test-organization", "23514"],
      ] as const) {
        await client.query("SAVEPOINT constraint_check");
        await assert.rejects(client.query(insert, [user, organization]), {
          code,
        });
        await client.query("ROLLBACK TO SAVEPOINT constraint_check");
      }
      await client.query("ROLLBACK");
    } finally {
      await client.end();
    }
  },
);

test("concurrent inbox inserts admit one event", { skip }, async () => {
  const a = new Client({ connectionString: requiredUrl(runtimeUrl) });
  const b = new Client({ connectionString: requiredUrl(runtimeUrl) });
  const eventId = randomUUID();
  let inserted = false;
  try {
    await Promise.all([a.connect(), b.connect()]);
    const sql = `INSERT INTO notification.inbox (event_id, consumer)
      VALUES ($1, 'notification-service') ON CONFLICT DO NOTHING RETURNING event_id`;
    const results = await Promise.all([
      a.query(sql, [eventId]),
      b.query(sql, [eventId]),
    ]);
    inserted = true;
    assert.equal(
      results.reduce((sum, result) => sum + (result.rowCount ?? 0), 0),
      1,
    );
  } finally {
    if (inserted) {
      await a.query(
        "DELETE FROM notification.inbox WHERE event_id = $1 AND consumer = 'notification-service'",
        [eventId],
      );
    }
    await Promise.all([a.end(), b.end()]);
  }
});
