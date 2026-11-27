// Throwaway PostGIS container helper shared by validate-migrations.mjs (task 16) and the database
// tests (task 17). Starts a container, applies the real bootstrap SQL, and offers psql helpers.
// The container, the admin password and all role passwords exist only for one run.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { root } from "./common.mjs";

export const IMAGE = "postgis/postgis:17-3.5";
export const ADMIN = "validation_admin";
export const DB = "pantryloop";

export const databaseDir = join(root, "database");

/** Services that have a database/<service>/bootstrap.sql (the seven Node services plus ai). */
export const bootstrapServices = readdirSync(databaseDir)
  .filter(
    (n) => !n.startsWith("_") && statSync(join(databaseDir, n)).isDirectory(),
  )
  .sort();

export function docker(args, options = {}) {
  return spawnSync("docker", args, {
    encoding: "utf8",
    cwd: root,
    ...options,
    env: { ...process.env, ...options.env },
  });
}

/** True when the Docker daemon answers. */
export function dockerAvailable() {
  const r = docker(["info", "--format", "{{.ServerVersion}}"], {
    timeout: 30000,
  });
  return r.status === 0;
}

const sleepSync = (ms) =>
  spawnSync(process.execPath, ["-e", `setTimeout(()=>{},${ms})`]);

/**
 * Start the container and apply the bootstrap SQL.
 * @param {{prefix?: string}} [options]
 */
export function startThrowawayPostgres({ prefix = "pantryloop-db" } = {}) {
  const container = `${prefix}-${randomBytes(4).toString("hex")}`;
  const secret = () => randomBytes(12).toString("hex");
  const adminPassword = secret();
  const passwords = {};
  for (const s of bootstrapServices) {
    passwords[`${s.toUpperCase()}_RT_PASSWORD`] = secret();
    passwords[`${s.toUpperCase()}_MIG_PASSWORD`] = secret();
  }

  /** Run SQL (or a file) through psql in the container. Returns exit status and combined output. */
  function psql({ user, password, sql, file, singleTransaction = false }) {
    const args = [
      "exec",
      "-i",
      "-e",
      "PGPASSWORD",
      "-e",
      "PGOPTIONS=-c client_min_messages=warning",
      ...Object.keys(passwords).flatMap((v) => ["-e", v]),
      container,
      "psql",
      "-X",
      "-q",
      "-t",
      "-A",
      "-h",
      "127.0.0.1",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      user,
      "-d",
      DB,
      ...(singleTransaction ? ["-1"] : []),
      ...(file ? ["-f", file] : ["-c", sql]),
    ];
    const r = docker(args, { env: { ...passwords, PGPASSWORD: password } });
    return {
      status: r.status,
      out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(),
    };
  }

  const admin = (sql) => psql({ user: ADMIN, password: adminPassword, sql });

  function waitForPostgres() {
    for (let i = 0; i < 60; i++) {
      const r = docker([
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        ADMIN,
        "-d",
        DB,
      ]);
      if (r.status === 0) return;
      sleepSync(1000);
    }
    throw new Error("PostgreSQL did not become ready in 60 seconds");
  }

  function cleanup({ keep = false } = {}) {
    if (keep) {
      console.log(`Container kept: ${container}`);
      return;
    }
    docker(["rm", "-f", "-v", container]);
  }

  console.log(`Starting ${IMAGE} as ${container}`);
  const run = docker(
    [
      "run",
      "-d",
      "--name",
      container,
      "-e",
      `POSTGRES_USER=${ADMIN}`,
      "-e",
      "POSTGRES_PASSWORD",
      "-e",
      `POSTGRES_DB=${DB}`,
      "-p",
      "127.0.0.1::5432",
      "-v",
      `${databaseDir}:/database:ro`,
      IMAGE,
    ],
    { env: { POSTGRES_PASSWORD: adminPassword } },
  );
  if (run.status !== 0) throw new Error(`docker run failed: ${run.stderr}`);

  try {
    waitForPostgres();
    // The image restarts once after its init phase. Require two consecutive successes.
    sleepSync(3000);
    waitForPostgres();

    const portLine = docker(["port", container, "5432/tcp"])
      .stdout.trim()
      .split(/\r?\n/)[0];
    const port = Number(portLine.slice(portLine.lastIndexOf(":") + 1));

    // Bootstrap with the real SQL, as bootstrap.mjs does.
    const sqlFiles = [
      ["_shared/00-admin.sql", true],
      ...bootstrapServices.map((s) => [`${s}/bootstrap.sql`, true]),
      ["_shared/99-finalize.sql", false],
    ];
    for (const [file, single] of sqlFiles) {
      const r = psql({
        user: ADMIN,
        password: adminPassword,
        file: `/database/${file}`,
        singleTransaction: single,
      });
      if (r.status !== 0)
        throw new Error(`bootstrap failed in ${file}: ${r.out}`);
    }
    console.log(`Bootstrap applied (${bootstrapServices.join(", ")})`);

    return {
      container,
      port,
      adminPassword,
      passwords,
      psql,
      admin,
      cleanup,
      /** Connection settings for the pg client (real TCP login). */
      connection: (user, password) => ({
        host: "127.0.0.1",
        port,
        database: DB,
        user,
        password,
      }),
      migrationUrl: (service) =>
        `postgresql://${service}_mig:${passwords[`${service.toUpperCase()}_MIG_PASSWORD`]}@127.0.0.1:${port}/${DB}?schema=${service}`,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
