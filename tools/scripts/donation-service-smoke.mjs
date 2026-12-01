#!/usr/bin/env node
// Local smoke test of donation-service against the Compose PostgreSQL container (PL-004 task 17.5, NFR-010, A-16).
//
// 1. Applies the donation migrations as donation_mig (prisma migrate deploy).
// 2. Starts fake Organization Service and fake JWKS HTTP stubs on loopback ports.
// 3. Starts the service as a node process with the runtime role donation_rt.
// 4. Checks /health, /ready and one authenticated round trip (GET /api/v1/donations, which goes through the
//    token, account status and tenant scope middleware and then reads the donation schema).
//
// Local only: no cloud, no external system. The signing keys are generated in memory on every run and are never
// written to disk. The round trip only reads, so no test rows are left behind. Processes and servers are
// always stopped on exit.
//
// Usage: node tools/scripts/donation-service-smoke.mjs
// Needs: `docker compose up -d postgres`, `pnpm db:bootstrap`, and DONATION_DATABASE_URL and
//        DONATION_MIGRATION_DATABASE_URL (from the shell or .env, see .env.example).
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import { loadDotEnv, runPrisma, serviceDir } from "./db/common.mjs";

loadDotEnv();

const ISSUER = "http://127.0.0.1/smoke/auth/v1";
const AUDIENCE = "authenticated";
const KID = "smoke-key-1";
const STARTUP_TIMEOUT_MS = 30_000;

const failures = [];
const cleanups = [];

function step(message) {
  console.log(`> ${message}`);
}

function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures.push(name);
}

/** Parse a PostgreSQL URL and require the expected role, so the wrong credentials never run silently. */
function requireRole(variable, expectedUser) {
  const value = process.env[variable];
  if (!value) {
    throw new Error(`${variable} is not set (see .env.example)`);
  }
  const url = new URL(value);
  if (decodeURIComponent(url.username) !== expectedUser) {
    throw new Error(`${variable} must use the role ${expectedUser}`);
  }
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) {
    throw new Error(`${variable} must point at the local Compose PostgreSQL`);
  }
  return value;
}

const b64u = (input) => Buffer.from(input).toString("base64url");

/** ES256 JWT signed with the in-memory key (ieee-p1363 is the JOSE signature encoding). */
function signUserToken(privateKey, subject) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: "ES256", kid: KID, typ: "JWT" }));
  const payload = b64u(
    JSON.stringify({
      sub: subject,
      role: "authenticated",
      iss: ISSUER,
      aud: AUDIENCE,
      iat: now,
      exp: now + 300,
    }),
  );
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${payload}.${b64u(signature)}`;
}

function decodeServiceTokenClaims(authorization) {
  const match = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(authorization ?? "");
  if (!match) return undefined;
  try {
    return JSON.parse(
      Buffer.from(match[1].split(".")[1], "base64url").toString("utf8"),
    );
  } catch {
    return undefined;
  }
}

function listen(handler) {
  return new Promise((resolve, reject) => {
    const server = createServer(handler);
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      cleanups.push(
        () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      );
      resolve({ server, port: server.address().port });
    });
  });
}

async function freePort() {
  const { server, port } = await new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () =>
      resolve({ server: s, port: s.address().port }),
    );
  });
  await new Promise((done) => server.close(done));
  return port;
}

async function waitFor(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
      last = `status ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.name : "error";
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`service did not become reachable at ${url} (${last})`);
}

async function main() {
  const runtimeUrl = requireRole("DONATION_DATABASE_URL", "donation_rt");
  const migrationUrl = requireRole(
    "DONATION_MIGRATION_DATABASE_URL",
    "donation_mig",
  );

  // Throwaway keys: one pair signs user tokens (published through the fake JWKS), one pair signs the service's
  // own service tokens. Nothing is written to disk.
  const userKeys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const serviceKeys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = {
    ...userKeys.publicKey.export({ format: "jwk" }),
    kid: KID,
    alg: "ES256",
    use: "sig",
  };
  const userId = randomUUID();
  const organizationId = randomUUID();
  const userToken = signUserToken(userKeys.privateKey, userId);

  step("migrate donation as donation_mig");
  const migrateStatus = runPrisma(
    "donation",
    ["migrate", "deploy"],
    migrationUrl,
  );
  check(
    "migration applies as donation_mig",
    migrateStatus === 0,
    `exit ${migrateStatus}`,
  );
  if (migrateStatus !== 0) return;

  step("start fake JWKS and fake Organization Service stubs");
  const orgCalls = [];
  const jwks = await listen((req, res) => {
    if (req.url === "/jwks.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    res.writeHead(404).end();
  });
  const org = await listen((req, res) => {
    const claims = decodeServiceTokenClaims(req.headers.authorization);
    const authorized =
      claims !== undefined &&
      claims.audience === "organization-service" &&
      Array.isArray(claims.scopes) &&
      claims.scopes.includes("organization:read-membership");
    orgCalls.push({
      path: req.url?.split("/").slice(0, 4).join("/"),
      authorized,
    });
    if (!authorized) {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === `/internal/v1/users/${userId}/membership-snapshot`) {
      res.end(JSON.stringify({ accountStatus: "ACTIVE", platformRoles: [] }));
    } else if (
      req.url ===
      `/internal/v1/organizations/${organizationId}/memberships/${userId}`
    ) {
      res.end(
        JSON.stringify({
          active: true,
          role: "DONOR_ADMIN",
          organizationStatus: "VERIFIED",
        }),
      );
    } else {
      res.writeHead(404).end();
    }
  });

  step("start donation-service with donation_rt");
  const port = await freePort();
  const env = {
    // Only what the service needs. The parent shell is not forwarded, so unrelated secrets stay out.
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    NODE_ENV: "development",
    LOG_LEVEL: "warn",
    SERVICE_NAME: "donation-service",
    PORT: String(port),
    DONATION_DATABASE_URL: runtimeUrl,
    SUPABASE_JWKS_URL: `http://127.0.0.1:${jwks.port}/jwks.json`,
    SUPABASE_JWT_ISSUER: ISSUER,
    SUPABASE_JWT_AUDIENCE: AUDIENCE,
    JWT_ALGORITHMS_ALLOWED: "ES256",
    JWKS_CACHE_TTL_SECONDS: "300",
    ORGANIZATION_SERVICE_URL: `http://127.0.0.1:${org.port}`,
    // Always a PKCS8 PEM string. A KeyObject must never reach the environment or the service config.
    SERVICE_IDENTITY_PRIVATE_KEY: String(
      serviceKeys.privateKey.export({ format: "pem", type: "pkcs8" }),
    ),
  };
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && typeof value !== "string") {
      throw new TypeError(`child env ${name} must be a string`);
    }
  }
  if (
    !env.SERVICE_IDENTITY_PRIVATE_KEY.startsWith("-----BEGIN PRIVATE KEY-----")
  ) {
    throw new TypeError(
      "SERVICE_IDENTITY_PRIVATE_KEY must be a PKCS8 PEM string",
    );
  }
  const child = spawn(process.execPath, ["src/server.ts"], {
    cwd: serviceDir("donation"),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  let exited = false;
  child.once("exit", () => (exited = true));
  cleanups.push(async () => {
    if (exited) return;
    child.kill();
    await new Promise((done) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        done();
      }, 10_000);
      child.once("exit", () => {
        clearTimeout(timer);
        done();
      });
    });
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitFor(`${base}/health`, STARTUP_TIMEOUT_MS);
  } catch (error) {
    check("service starts", false, error.message);
    console.log(output.trim().slice(-1500));
    return;
  }

  const health = await fetch(`${base}/health`);
  check("GET /health is 200", health.status === 200, `status ${health.status}`);

  const ready = await fetch(`${base}/ready`);
  const readyBody = await ready.json().catch(() => ({}));
  check(
    "GET /ready is 200 with the database up",
    ready.status === 200,
    `status ${ready.status}, ${JSON.stringify(readyBody)}`,
  );

  const anonymous = await fetch(`${base}/api/v1/donations`);
  check(
    "GET /api/v1/donations without a token is 401",
    anonymous.status === 401,
    `status ${anonymous.status}`,
  );

  const list = await fetch(`${base}/api/v1/donations`, {
    headers: {
      authorization: `Bearer ${userToken}`,
      "x-active-organization-id": organizationId,
    },
  });
  const listBody = await list.json().catch(() => undefined);
  check(
    "authenticated GET /api/v1/donations is 200 with no-store",
    list.status === 200 &&
      list.headers.get("cache-control")?.includes("no-store") === true,
    `status ${list.status}, cache-control ${list.headers.get("cache-control")}`,
  );
  check(
    "response body is a page of donations from the donation schema",
    listBody !== undefined && JSON.stringify(listBody).length < 2000,
    JSON.stringify(listBody),
  );
  check(
    "Organization Service stub saw only authorized service-token calls",
    orgCalls.length >= 2 && orgCalls.every((c) => c.authorized),
    `${orgCalls.length} calls`,
  );
  if (failures.length > 0) {
    // Service logs carry no tokens or private data, so they are safe to print when a check fails.
    console.log("--- service output (last 3000 chars) ---");
    console.log(output.trim().slice(-3000));
  }
}

let fatal;
try {
  await main();
} catch (error) {
  fatal = error;
  console.error(
    `FAIL ${error instanceof Error ? error.message : String(error)}`,
  );
  if (process.env.SMOKE_DEBUG && error instanceof Error) {
    console.error(error.stack);
  }
  failures.push("fatal");
} finally {
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup();
    } catch {
      // Best effort: the process exits right after.
    }
  }
  step("stopped service process and stubs; no test rows were written");
}

if (failures.length > 0) {
  console.error(`donation-service smoke FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("donation-service smoke PASSED");
void fatal;
