/**
 * Local smoke test of organization-service (PL-003 task 15.5).
 *
 * 1. Applies Prisma migrations with the migration role (organization_mig) to the local Compose PostGIS.
 * 2. Starts the service with the runtime role (organization_rt).
 * 3. Checks /health and /ready, then one authenticated round trip (GET /api/v1/organizations)
 *    with a token signed by the in-process TestAuthProvider. A loopback JWKS endpoint serves its
 *    public key, so no cloud or Supabase call is made.
 *
 * Local only: refuses any database host that is not loopback. Database URLs are read from
 * ORGANIZATION_DATABASE_URL and ORGANIZATION_MIGRATION_DATABASE_URL and are never printed.
 *
 * Run: node tools/scripts/organization-service-smoke.ts
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TestAuthProvider } from "../../libs/backend/common/src/auth/auth-provider.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const serviceDir = join(root, "apps", "services", "organization-service");
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function fail(message: string): never {
  console.error(`SMOKE FAILED: ${message}`);
  process.exit(1);
}

function requireLocalUrl(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") fail(`${name} is not set`);
  let host: string;
  try {
    host = new URL(value).hostname;
  } catch {
    return fail(`${name} is not a valid URL`);
  }
  if (!LOOPBACK.has(host)) {
    fail(`${name} points to a non-local host; refusing to run`);
  }
  return value;
}

const runtimeUrl = requireLocalUrl("ORGANIZATION_DATABASE_URL");
requireLocalUrl("ORGANIZATION_MIGRATION_DATABASE_URL");

const checks: { name: string; ok: boolean; detail: string }[] = [];
function record(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

async function waitFor(
  url: string,
  timeoutMs: number,
  alive: () => boolean,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && alive()) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.status > 0) return true;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function main(): Promise<void> {
  // 1. Migrate with the migration role (URL is passed through the environment only).
  console.log("> prisma migrate deploy (organization_mig)");
  const migrate = spawnSync(
    process.execPath,
    [join(root, "tools", "scripts", "db", "migrate.mjs"), "organization"],
    { cwd: root, stdio: "inherit", env: process.env },
  );
  if (migrate.status !== 0) fail(`migration exited with ${migrate.status}`);
  record("migrate", true, "migrations applied with organization_mig");

  // 2. Loopback JWKS for the test provider.
  const provider = await TestAuthProvider.create();
  const jwksServer = createServer((req, res) => {
    if (req.url === "/jwks.json") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(provider.jwks()));
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>((r) => jwksServer.listen(0, "127.0.0.1", r));
  const jwksPort = (jwksServer.address() as AddressInfo).port;

  // Free port for the service.
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));

  // 3. Start the service with the runtime role.
  const env: NodeJS.ProcessEnv = {
    PATH: process.env["PATH"],
    SystemRoot: process.env["SystemRoot"],
    NODE_ENV: "development",
    LOG_LEVEL: "warn",
    SERVICE_NAME: "organization-service",
    PORT: String(port),
    ORGANIZATION_DATABASE_URL: runtimeUrl,
    SUPABASE_JWKS_URL: `http://127.0.0.1:${jwksPort}/jwks.json`,
    SUPABASE_JWT_ISSUER: provider.issuer,
    SUPABASE_JWT_AUDIENCE: provider.audience,
    JWT_ALGORITHMS_ALLOWED: "ES256",
    JWKS_CACHE_TTL_SECONDS: "600",
  };
  const child = spawn(process.execPath, ["src/server.ts"], {
    cwd: serviceDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let exited = false;
  child.on("exit", () => {
    exited = true;
  });
  let output = "";
  child.stdout.on("data", (d: Buffer) => (output += d.toString()));
  child.stderr.on("data", (d: Buffer) => (output += d.toString()));

  const base = `http://127.0.0.1:${port}`;
  try {
    const up = await waitFor(`${base}/health`, 30000, () => !exited);
    if (!up) {
      console.error(output.slice(-2000));
      fail("service did not start");
    }

    const health = await fetch(`${base}/health`);
    record("/health", health.status === 200, `status ${health.status}`);

    const ready = await fetch(`${base}/ready`);
    const readyBody = (await ready.json().catch(() => ({}))) as {
      status?: string;
    };
    record(
      "/ready",
      ready.status === 200,
      `status ${ready.status}, ${readyBody.status ?? "no status"}`,
    );

    const token = await provider.issueToken();
    const authed = await fetch(`${base}/api/v1/organizations`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const authedBody = (await authed.json().catch(() => ({}))) as {
      items?: unknown[];
    };
    record(
      "authenticated round trip",
      authed.status === 200 && Array.isArray(authedBody.items),
      `GET /api/v1/organizations -> ${authed.status}, items=${
        Array.isArray(authedBody.items) ? authedBody.items.length : "n/a"
      }`,
    );

    const anon = await fetch(`${base}/api/v1/organizations`);
    record(
      "unauthenticated rejected",
      anon.status === 401,
      `status ${anon.status}`,
    );
  } finally {
    child.kill();
    jwksServer.close();
  }

  if (checks.some((c) => !c.ok)) {
    console.error(output.slice(-1500));
    fail("one or more checks failed");
  }
  console.log("SMOKE PASSED");
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : "unexpected error");
});
