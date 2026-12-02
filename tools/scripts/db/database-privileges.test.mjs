// Database privilege tests (PL-000 task 17, R10, A6).
//
// Starts a throwaway PostGIS container, applies the real bootstrap SQL and the real Prisma baselines
// (as each <svc>_mig role), then logs in over TCP with the pg client as every <svc>_rt and <svc>_mig
// role and checks what each one can and cannot do. Nothing here inspects privilege catalogs to decide
// the outcome: every denial is an actual statement that must fail with SQLSTATE 42501.
//
// Covers the seven Node services plus the ai schema. The ai schema has no Prisma baseline in PL-000,
// so its tables are created as ai_mig from the donation baseline SQL (same shape, same code path).
//
// Run: pnpm test:db   (needs Docker; fails loudly without it)
// Env: PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER=1 turns a missing Docker daemon into a skip.
//      PANTRYLOOP_DB_TESTS_KEEP=1 leaves the container running for debugging.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { nodeServices, runPrisma, serviceDir } from "./common.mjs";
import {
  bootstrapServices,
  dockerAvailable,
  startThrowawayPostgres,
} from "./throwaway-postgres.mjs";

const INSUFFICIENT_PRIVILEGE = "42501";
const TABLES = ["outbox", "inbox", "audit_event", "_prisma_migrations"];
const OWN_DML_TABLES = ["outbox", "inbox"];

const services = bootstrapServices; // seven Node services plus ai
const nodeOnes = nodeServices();

/** A statement per table that is valid against its columns, so a denial can only be about privileges. */
const INSERT_SQL = {
  outbox: (s) =>
    `INSERT INTO ${s}.outbox (event_type, payload) VALUES ('t', '{}')`,
  inbox: (s) =>
    `INSERT INTO ${s}.inbox (event_id, consumer) VALUES (gen_random_uuid(), 'c')`,
  audit_event: (s) =>
    `INSERT INTO ${s}.audit_event (actor, action, resource, outcome) VALUES ('a', 'b', 'c', 'd')`,
  _prisma_migrations: (s) =>
    `INSERT INTO ${s}._prisma_migrations (id, checksum, migration_name) VALUES ('x', 'x', 'x')`,
};
const UPDATE_SQL = {
  outbox: (s) => `UPDATE ${s}.outbox SET event_type = 'u'`,
  inbox: (s) => `UPDATE ${s}.inbox SET consumer = 'u'`,
  audit_event: (s) => `UPDATE ${s}.audit_event SET outcome = 'u'`,
  _prisma_migrations: (s) => `UPDATE ${s}._prisma_migrations SET logs = 'u'`,
};

let assertions = 0;
/** Number of rt/mig checks that ran, printed at the end so the report shows real counts. */
const counts = { denied: 0, allowed: 0 };

const skipSwitch = process.env.PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER === "1";
const haveDocker = dockerAvailable();

if (!haveDocker && !skipSwitch) {
  test("Docker is required for the database tests", () => {
    assert.fail(
      "Docker daemon is not reachable. Start Docker, or set PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER=1 to skip explicitly.",
    );
  });
} else {
  describe(
    "database privileges",
    {
      skip: haveDocker
        ? false
        : "Docker unavailable and PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER=1",
    },
    () => registerSuite(),
  );
}

function registerSuite() {
  let db;
  /** @type {Record<string, pg.Client>} keyed by role name */
  const clients = {};

  const rt = (s) => clients[`${s}_rt`];
  const mig = (s) => clients[`${s}_mig`];

  /** Runs sql in a transaction that is always rolled back. Returns null when denied with 42501, else a message. */
  async function expectDenied(client, sql, label) {
    assertions++;
    counts.denied++;
    await client.query("BEGIN");
    try {
      await client.query(sql);
      return `${label}: unexpectedly allowed (${sql})`;
    } catch (error) {
      return error.code === INSUFFICIENT_PRIVILEGE
        ? null
        : `${label}: expected SQLSTATE 42501, got ${error.code} ${error.message} (${sql})`;
    } finally {
      await client.query("ROLLBACK");
    }
  }

  /** Runs sql in a transaction that is always rolled back. Returns null when it succeeds. */
  async function expectAllowed(client, sql, label) {
    assertions++;
    counts.allowed++;
    await client.query("BEGIN");
    try {
      await client.query(sql);
      return null;
    } catch (error) {
      return `${label}: unexpectedly denied, ${error.code} ${error.message} (${sql})`;
    } finally {
      await client.query("ROLLBACK");
    }
  }

  const noFailures = (failures) =>
    assert.deepEqual(
      failures.filter(Boolean),
      [],
      "all checks must pass; failures listed",
    );

  before(async () => {
    db = startThrowawayPostgres({ prefix: "pantryloop-dbtest" });

    // Real Prisma baselines as each migration role (the same path CI and operators use).
    for (const service of nodeOnes) {
      const status = runPrisma(
        service,
        ["migrate", "deploy"],
        db.migrationUrl(service),
      );
      assert.equal(status, 0, `${service}: prisma migrate deploy`);
    }

    // ai has no Prisma baseline yet. Create the same tables as ai_mig, over a real login.
    const donationBaseline = readFileSync(
      `${serviceDir("donation")}/prisma/migrations/20261125000000_baseline/migration.sql`,
      "utf8",
    );
    const aiMig = new pg.Client(
      db.connection("ai_mig", db.passwords.AI_MIG_PASSWORD),
    );
    await aiMig.connect();
    await aiMig.query(donationBaseline);
    await aiMig.query(
      `CREATE TABLE "_prisma_migrations" (
         id VARCHAR(36) PRIMARY KEY, checksum VARCHAR(64) NOT NULL, finished_at TIMESTAMPTZ,
         migration_name VARCHAR(255) NOT NULL, logs TEXT, rolled_back_at TIMESTAMPTZ,
         started_at TIMESTAMPTZ NOT NULL DEFAULT now(), applied_steps_count INTEGER NOT NULL DEFAULT 0)`,
    );
    await aiMig.end();

    // Seed one row per table in every schema as the admin, so a denied read is a real denial.
    for (const s of services) {
      for (const table of TABLES) {
        if (table === "_prisma_migrations") continue;
        const r = db.admin(INSERT_SQL[table](s));
        assert.equal(r.status, 0, `seed ${s}.${table}: ${r.out}`);
      }
    }

    for (const s of services) {
      for (const kind of ["rt", "mig"]) {
        const role = `${s}_${kind}`;
        const client = new pg.Client(
          db.connection(
            role,
            db.passwords[`${s.toUpperCase()}_${kind.toUpperCase()}_PASSWORD`],
          ),
        );
        await client.connect();
        clients[role] = client;
      }
    }
  });

  after(async () => {
    await Promise.allSettled(Object.values(clients).map((c) => c.end()));
    db?.cleanup({ keep: process.env.PANTRYLOOP_DB_TESTS_KEEP === "1" });
    console.log(
      `\nDatabase privilege checks executed: ${assertions} (denied-as-expected ${counts.denied}, allowed-as-expected ${counts.allowed})`,
    );
  });

  describe("fixture", () => {
    test("eight schemas, each with the four baseline tables, every table owned by <svc>_mig", async () => {
      assert.equal(services.length, 8);
      assert.ok(services.includes("ai"));
      const result = db.admin(
        `SELECT string_agg(n.nspname || '.' || c.relname || ':' || o.rolname, ',' ORDER BY n.nspname, c.relname)
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles o ON o.oid = c.relowner
         WHERE c.relkind = 'r' AND n.nspname = ANY('{${services.join(",")}}')`,
      );
      assert.equal(result.status, 0, result.out);
      const rows = result.out.split(",");
      // Services add domain tables in their own migrations (PL-003 onward), so the baseline set is
      // a subset. Ownership must hold for every table, baseline or domain.
      const baseline = services.flatMap((s) =>
        TABLES.map((t) => `${s}.${t}:${s}_mig`),
      );
      const missing = baseline.filter((r) => !rows.includes(r));
      assert.deepEqual(missing, [], "baseline tables missing or wrongly owned");
      const wrongOwner = rows.filter((r) => {
        const [qualified, owner] = r.split(":");
        return owner !== `${(qualified ?? "").split(".")[0]}_mig`;
      });
      assert.deepEqual(wrongOwner, [], "tables not owned by their <svc>_mig");
    });
  });

  for (const s of services) {
    describe(`${s}_rt (runtime role)`, () => {
      test("can DML its own outbox and inbox", async () => {
        const failures = [];
        for (const table of OWN_DML_TABLES) {
          failures.push(
            await expectAllowed(
              rt(s),
              INSERT_SQL[table](s),
              `${s}_rt INSERT ${table}`,
            ),
            await expectAllowed(
              rt(s),
              `SELECT * FROM ${s}.${table}`,
              `${s}_rt SELECT ${table}`,
            ),
            await expectAllowed(
              rt(s),
              UPDATE_SQL[table](s),
              `${s}_rt UPDATE ${table}`,
            ),
            await expectAllowed(
              rt(s),
              `DELETE FROM ${s}.${table}`,
              `${s}_rt DELETE ${table}`,
            ),
          );
        }
        noFailures(failures);
      });

      test("audit_event is append-only: INSERT and SELECT work, everything else is denied", async () => {
        const failures = [
          await expectAllowed(
            rt(s),
            INSERT_SQL.audit_event(s),
            `${s}_rt INSERT audit_event`,
          ),
          await expectAllowed(
            rt(s),
            `SELECT * FROM ${s}.audit_event`,
            `${s}_rt SELECT audit_event`,
          ),
        ];
        const denied = {
          UPDATE: UPDATE_SQL.audit_event(s),
          DELETE: `DELETE FROM ${s}.audit_event`,
          TRUNCATE: `TRUNCATE ${s}.audit_event`,
          "UPSERT (ON CONFLICT DO UPDATE)": `INSERT INTO ${s}.audit_event (id, actor, action, resource, outcome) VALUES ('00000000-0000-4000-8000-000000000000', 'a','b','c','d') ON CONFLICT (id) DO UPDATE SET outcome = 'u'`,
          "SELECT ... FOR UPDATE": `SELECT * FROM ${s}.audit_event FOR UPDATE`,
          "ALTER TABLE": `ALTER TABLE ${s}.audit_event ADD COLUMN x int`,
          "DROP TABLE": `DROP TABLE ${s}.audit_event`,
          "DISABLE TRIGGER": `ALTER TABLE ${s}.audit_event DISABLE TRIGGER ALL`,
        };
        for (const [op, sql] of Object.entries(denied)) {
          failures.push(await expectDenied(rt(s), sql, `${s}_rt ${op}`));
        }
        // PostgreSQL only warns ("no privileges were granted") when a non-owner without grant option
        // runs GRANT, so assert the effect: the runtime role still cannot UPDATE afterwards.
        await rt(s).query(`GRANT UPDATE ON ${s}.audit_event TO ${s}_rt`);
        failures.push(
          await expectDenied(
            rt(s),
            UPDATE_SQL.audit_event(s),
            `${s}_rt UPDATE after self-GRANT`,
          ),
        );
        noFailures(failures);
      });

      test("_prisma_migrations: no access at all (SELECT, INSERT, UPDATE, DELETE, TRUNCATE)", async () => {
        const t = `${s}._prisma_migrations`;
        noFailures([
          await expectDenied(rt(s), `SELECT * FROM ${t}`, `${s}_rt SELECT`),
          await expectDenied(
            rt(s),
            INSERT_SQL._prisma_migrations(s),
            `${s}_rt INSERT`,
          ),
          await expectDenied(
            rt(s),
            UPDATE_SQL._prisma_migrations(s),
            `${s}_rt UPDATE`,
          ),
          await expectDenied(rt(s), `DELETE FROM ${t}`, `${s}_rt DELETE`),
          await expectDenied(rt(s), `TRUNCATE ${t}`, `${s}_rt TRUNCATE`),
        ]);
      });

      test("cannot CREATE, ALTER, DROP or TRUNCATE tables in its own schema", async () => {
        noFailures([
          await expectDenied(
            rt(s),
            `CREATE TABLE ${s}.rt_made (id int)`,
            "CREATE TABLE",
          ),
          await expectDenied(
            rt(s),
            `ALTER TABLE ${s}.outbox ADD COLUMN x int`,
            "ALTER TABLE",
          ),
          await expectDenied(rt(s), `DROP TABLE ${s}.outbox`, "DROP TABLE"),
          await expectDenied(rt(s), `TRUNCATE ${s}.outbox`, "TRUNCATE outbox"),
          await expectDenied(rt(s), `TRUNCATE ${s}.inbox`, "TRUNCATE inbox"),
          await expectDenied(
            rt(s),
            `CREATE INDEX rt_idx ON ${s}.outbox (created_at)`,
            "CREATE INDEX",
          ),
          await expectDenied(
            rt(s),
            `CREATE FUNCTION ${s}.rt_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'`,
            "CREATE FUNCTION",
          ),
          await expectDenied(
            rt(s),
            `CREATE TEMP TABLE rt_tmp (id int)`,
            "CREATE TEMP TABLE",
          ),
        ]);
      });

      test("cannot CREATE SCHEMA, or create or alter anything in public", async () => {
        noFailures([
          await expectDenied(rt(s), `CREATE SCHEMA rt_schema`, "CREATE SCHEMA"),
          await expectDenied(
            rt(s),
            `CREATE TABLE public.rt_made (id int)`,
            "CREATE TABLE public",
          ),
          await expectDenied(
            rt(s),
            `CREATE FUNCTION public.rt_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'`,
            "CREATE FUNCTION public",
          ),
          await expectDenied(
            rt(s),
            `DELETE FROM public.spatial_ref_sys`,
            "DELETE public.spatial_ref_sys",
          ),
          await expectDenied(
            rt(s),
            `DROP TABLE public.spatial_ref_sys`,
            "DROP public.spatial_ref_sys",
          ),
        ]);
      });

      test("can still use PostGIS from public", async () => {
        noFailures([
          await expectAllowed(
            rt(s),
            `SELECT ST_AsText(ST_SetSRID(ST_MakePoint(72.57, 23.02), 4326)), ST_Distance(ST_MakePoint(0,0)::geography, ST_MakePoint(0,1)::geography)`,
            `${s}_rt PostGIS`,
          ),
        ]);
      });

      test("cannot escalate: SET ROLE to other roles, admin catalogs, pl_admin functions", async () => {
        const failures = [];
        for (const other of services) {
          for (const kind of ["rt", "mig"]) {
            if (other === s && kind === "rt") continue;
            failures.push(
              await expectDenied(
                rt(s),
                `SET ROLE ${other}_${kind}`,
                `${s}_rt SET ROLE ${other}_${kind}`,
              ),
            );
          }
        }
        failures.push(
          await expectDenied(
            rt(s),
            `SET SESSION AUTHORIZATION validation_admin`,
            "SET SESSION AUTHORIZATION",
          ),
          await expectDenied(
            rt(s),
            `SELECT rolpassword FROM pg_authid`,
            "pg_authid",
          ),
          await expectDenied(
            rt(s),
            `SELECT passwd FROM pg_shadow`,
            "pg_shadow",
          ),
          await expectDenied(
            rt(s),
            `SELECT pl_admin.enforce_audit_append_only()`,
            "pl_admin.enforce_audit_append_only",
          ),
          await expectDenied(
            rt(s),
            `DROP EVENT TRIGGER pl_enforce_audit_append_only`,
            "DROP EVENT TRIGGER",
          ),
        );
        noFailures(failures);
      });

      test("sees no other schema through information_schema, and no role password hashes", async () => {
        const others = services.filter((o) => o !== s);
        const list = others.map((o) => `'${o}'`).join(",");
        for (const view of ["tables", "columns", "table_privileges"]) {
          assertions++;
          const { rows } = await rt(s).query(
            `SELECT count(*)::int AS n FROM information_schema.${view} WHERE table_schema IN (${list})`,
          );
          assert.equal(rows[0].n, 0, `information_schema.${view}`);
        }
        assertions++;
        const own = await rt(s).query(
          `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = $1`,
          [s],
        );
        assert.ok(
          own.rows[0].n >= 3,
          "own tables are visible (positive control)",
        );
        assertions++;
        const schemata = await rt(s).query(
          `SELECT schema_name FROM information_schema.schemata WHERE schema_name IN (${list}, 'pl_admin')`,
        );
        assert.deepEqual(schemata.rows, []);
        assertions++;
        const hashes = await rt(s).query(
          `SELECT count(*)::int AS n FROM pg_roles WHERE rolpassword IS NOT NULL AND rolpassword <> '********'`,
        );
        assert.equal(hashes.rows[0].n, 0);
      });
    });

    describe(`${s}_rt against every other schema`, () => {
      for (const other of services.filter((o) => o !== s)) {
        test(`${s}_rt cannot SELECT, INSERT, UPDATE, DELETE, TRUNCATE or run DDL in ${other}`, async () => {
          const failures = [];
          for (const table of TABLES) {
            const t = `${other}.${table}`;
            failures.push(
              await expectDenied(
                rt(s),
                `SELECT * FROM ${t}`,
                `${s}_rt SELECT ${t}`,
              ),
              await expectDenied(
                rt(s),
                INSERT_SQL[table](other),
                `${s}_rt INSERT ${t}`,
              ),
              await expectDenied(
                rt(s),
                UPDATE_SQL[table](other),
                `${s}_rt UPDATE ${t}`,
              ),
              await expectDenied(
                rt(s),
                `DELETE FROM ${t}`,
                `${s}_rt DELETE ${t}`,
              ),
              await expectDenied(
                rt(s),
                `TRUNCATE ${t}`,
                `${s}_rt TRUNCATE ${t}`,
              ),
              await expectDenied(
                rt(s),
                `ALTER TABLE ${t} ADD COLUMN x int`,
                `${s}_rt ALTER ${t}`,
              ),
              await expectDenied(rt(s), `DROP TABLE ${t}`, `${s}_rt DROP ${t}`),
            );
          }
          failures.push(
            await expectDenied(
              rt(s),
              `CREATE TABLE ${other}.rt_made (id int)`,
              `${s}_rt CREATE TABLE in ${other}`,
            ),
          );
          noFailures(failures);
        });
      }
    });

    describe(`${s}_mig (migration role)`, () => {
      test("can run DDL in its own schema and the runtime role gets DML on the result", async () => {
        const failures = [];
        await mig(s).query(`CREATE TABLE ${s}.scratch (id int PRIMARY KEY)`);
        try {
          failures.push(
            await expectAllowed(
              mig(s),
              `ALTER TABLE ${s}.scratch ADD COLUMN note text`,
              `${s}_mig ALTER`,
            ),
            await expectAllowed(
              mig(s),
              `CREATE INDEX scratch_idx ON ${s}.scratch (id)`,
              `${s}_mig CREATE INDEX`,
            ),
            await expectAllowed(
              mig(s),
              `TRUNCATE ${s}.scratch`,
              `${s}_mig TRUNCATE`,
            ),
            // Default privileges: new tables are usable by the runtime role (DML), nothing more.
            await expectAllowed(
              rt(s),
              `INSERT INTO ${s}.scratch (id) VALUES (1)`,
              `${s}_rt INSERT on new table`,
            ),
            await expectDenied(
              rt(s),
              `TRUNCATE ${s}.scratch`,
              `${s}_rt TRUNCATE on new table`,
            ),
          );
        } finally {
          await mig(s).query(`DROP TABLE ${s}.scratch`);
        }
        noFailures(failures);
      });

      test("owns and can read its own tables and migration history", async () => {
        const failures = [];
        for (const table of TABLES) {
          failures.push(
            await expectAllowed(
              mig(s),
              `SELECT * FROM ${s}.${table}`,
              `${s}_mig SELECT ${table}`,
            ),
          );
        }
        noFailures(failures);
      });

      test("cannot CREATE SCHEMA or create anything in public; can use PostGIS", async () => {
        noFailures([
          await expectDenied(
            mig(s),
            `CREATE SCHEMA mig_schema`,
            "CREATE SCHEMA",
          ),
          await expectDenied(
            mig(s),
            `CREATE TABLE public.mig_made (id int)`,
            "CREATE TABLE public",
          ),
          await expectDenied(
            mig(s),
            `DROP TABLE public.spatial_ref_sys`,
            "DROP public.spatial_ref_sys",
          ),
          await expectAllowed(
            mig(s),
            `SELECT ST_AsText(ST_MakePoint(1, 2))`,
            `${s}_mig PostGIS`,
          ),
          await expectDenied(
            mig(s),
            `SELECT pl_admin.enforce_audit_append_only()`,
            "pl_admin function",
          ),
          await expectDenied(
            mig(s),
            `SELECT rolpassword FROM pg_authid`,
            "pg_authid",
          ),
        ]);
      });

      test("a migration GRANT of UPDATE, DELETE or TRUNCATE on audit_event leaves the runtime role denied (event trigger)", async () => {
        // Committed on purpose: the trigger must undo it after the command, not just on rollback.
        await mig(s).query(
          `GRANT UPDATE, DELETE, TRUNCATE ON ${s}.audit_event TO ${s}_rt`,
        );
        await mig(s).query(`GRANT ALL ON ${s}.audit_event TO PUBLIC`);
        await mig(s).query(
          `GRANT UPDATE, DELETE ON ALL TABLES IN SCHEMA ${s} TO ${s}_rt`,
        );
        const failures = [
          await expectDenied(
            rt(s),
            UPDATE_SQL.audit_event(s),
            `${s}_rt UPDATE after GRANT`,
          ),
          await expectDenied(
            rt(s),
            `DELETE FROM ${s}.audit_event`,
            `${s}_rt DELETE after GRANT`,
          ),
          await expectDenied(
            rt(s),
            `TRUNCATE ${s}.audit_event`,
            `${s}_rt TRUNCATE after GRANT`,
          ),
          await expectAllowed(
            rt(s),
            INSERT_SQL.audit_event(s),
            `${s}_rt INSERT after GRANT`,
          ),
          await expectAllowed(
            rt(s),
            `SELECT * FROM ${s}.audit_event`,
            `${s}_rt SELECT after GRANT`,
          ),
        ];
        // Same for a migration that recreates the table in place.
        await mig(s).query(
          `ALTER TABLE ${s}.audit_event ADD COLUMN IF NOT EXISTS probe int`,
        );
        failures.push(
          await expectDenied(
            rt(s),
            UPDATE_SQL.audit_event(s),
            `${s}_rt UPDATE after ALTER TABLE`,
          ),
        );
        // _prisma_migrations stays closed to the runtime role after the blanket GRANT above.
        failures.push(
          await expectDenied(
            rt(s),
            `SELECT * FROM ${s}._prisma_migrations`,
            `${s}_rt SELECT _prisma_migrations after GRANT`,
          ),
        );
        await mig(s).query(`ALTER TABLE ${s}.audit_event DROP COLUMN probe`);
        noFailures(failures);
      });

      test("a new audit_event table created by the migration role is append-only from the first statement", async () => {
        // Build a second schema-local table named audit_event in a fresh scratch schema is not possible
        // (no CREATE SCHEMA), so drop and recreate the real one, as a destructive migration would.
        await mig(s).query(
          `DROP TABLE ${s}.audit_event; CREATE TABLE ${s}.audit_event (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), occurred_at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL, action text NOT NULL, resource text NOT NULL, outcome text NOT NULL, correlation_id text, metadata jsonb NOT NULL DEFAULT '{}')`,
        );
        noFailures([
          await expectAllowed(
            rt(s),
            INSERT_SQL.audit_event(s),
            `${s}_rt INSERT recreated audit_event`,
          ),
          await expectDenied(
            rt(s),
            UPDATE_SQL.audit_event(s),
            `${s}_rt UPDATE recreated audit_event`,
          ),
          await expectDenied(
            rt(s),
            `DELETE FROM ${s}.audit_event`,
            `${s}_rt DELETE recreated audit_event`,
          ),
          await expectDenied(
            rt(s),
            `TRUNCATE ${s}.audit_event`,
            `${s}_rt TRUNCATE recreated audit_event`,
          ),
        ]);
      });
    });

    describe(`${s}_mig against every other schema`, () => {
      for (const other of services.filter((o) => o !== s)) {
        test(`${s}_mig cannot read, write or run DDL in ${other}`, async () => {
          const failures = [];
          for (const table of TABLES) {
            const t = `${other}.${table}`;
            failures.push(
              await expectDenied(
                mig(s),
                `SELECT * FROM ${t}`,
                `${s}_mig SELECT ${t}`,
              ),
              await expectDenied(
                mig(s),
                INSERT_SQL[table](other),
                `${s}_mig INSERT ${t}`,
              ),
              await expectDenied(
                mig(s),
                UPDATE_SQL[table](other),
                `${s}_mig UPDATE ${t}`,
              ),
              await expectDenied(
                mig(s),
                `DELETE FROM ${t}`,
                `${s}_mig DELETE ${t}`,
              ),
              await expectDenied(
                mig(s),
                `TRUNCATE ${t}`,
                `${s}_mig TRUNCATE ${t}`,
              ),
              await expectDenied(
                mig(s),
                `ALTER TABLE ${t} ADD COLUMN x int`,
                `${s}_mig ALTER ${t}`,
              ),
              await expectDenied(
                mig(s),
                `DROP TABLE ${t}`,
                `${s}_mig DROP ${t}`,
              ),
              await expectDenied(
                mig(s),
                `GRANT SELECT ON ${t} TO ${s}_mig`,
                `${s}_mig GRANT on ${t}`,
              ),
            );
          }
          failures.push(
            await expectDenied(
              mig(s),
              `CREATE TABLE ${other}.mig_made (id int)`,
              `${s}_mig CREATE TABLE in ${other}`,
            ),
            await expectDenied(
              mig(s),
              `SET ROLE ${other}_mig`,
              `${s}_mig SET ROLE ${other}_mig`,
            ),
          );
          noFailures(failures);
        });
      }
    });
  }
}
