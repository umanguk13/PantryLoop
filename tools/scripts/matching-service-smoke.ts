/**
 * Local smoke test of matching-service (PL-006 task 12.4, SEC-006, DO-002).
 *
 * 1. Applies the Prisma migrations with the migration role (matching_mig) to the local Compose PostGIS.
 * 2. Seeds SYNTHETIC test data through the runtime-role repositories: one PolicyVersion (activated), one NGO
 *    projection and one donation projection. Every code carries the prefix `smoke-synthetic-`, the policy is
 *    created by the user `smoke-test-synthetic`, and every value is made up for this script. The script refuses to
 *    run when a policy version is already active, so it never supersedes real policy.
 * 3. Starts fake Organization Service and JWKS stubs on loopback ports, then starts the service with the runtime
 *    role (matching_rt), with RabbitMQ when the local broker is configured.
 * 4. Checks /health, /ready, then one authenticated marketplace round trip (test token from the in-process
 *    TestAuthProvider), the recommendation read, an internal evaluate with a test service token, and /metrics.
 * 5. Stops the service and removes everything it seeded (the policy row is removed by the migration role, which
 *    disables the immutability trigger for that one transaction, as the repository tests do).
 *
 * Local only: refuses any database host that is not loopback and makes no cloud call. Signing keys are generated
 * in memory on every run and never written to disk. Database URLs are read from MATCHING_DATABASE_URL and
 * MATCHING_MIGRATION_DATABASE_URL (shell or the git-ignored root .env) and are never printed.
 *
 * Run: node tools/scripts/matching-service-smoke.ts
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ServiceIdentitySigner } from "../../libs/backend/common/src/service-identity-signer.ts";
import { TestAuthProvider } from "../../libs/backend/common/src/auth/auth-provider.ts";
import { ELIGIBILITY_REASON_CODES } from "../../apps/services/matching-service/src/modules/matching/domain/snapshot-types.ts";
import { createMatchingRuntime } from "../../apps/services/matching-service/src/modules/matching/infrastructure/prisma/runtime.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const serviceDir = join(root, "apps", "services", "matching-service");
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const SYNTHETIC = "smoke-synthetic-";
const CREATED_BY = "smoke-test-synthetic";
const CATEGORY = `${SYNTHETIC}category`;
const UNIT = `${SYNTHETIC}unit`;
const CAPABILITY = `${SYNTHETIC}capability`;
const TAG = `${SYNTHETIC}tag`;
// A point far from every demo location, so no other row is near it.
const LAT = -57.25;
const LNG = 100.25;

const envFile = join(root, ".env");
if (existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile); // does not override variables already set
  } catch {
    // an unreadable .env falls back to the shell environment
  }
}

function fail(message: string): never {
  console.error(`SMOKE FAILED: ${message}`);
  process.exit(1);
}

function requireLocalUrl(name: string, expectedUser: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") fail(`${name} is not set`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail(`${name} is not a valid URL`);
  }
  if (!LOOPBACK.has(url.hostname)) {
    fail(`${name} points to a non-local host; refusing to run`);
  }
  if (decodeURIComponent(url.username) !== expectedUser) {
    fail(`${name} must use the role ${expectedUser}`);
  }
  return value;
}

const runtimeUrl = requireLocalUrl("MATCHING_DATABASE_URL", "matching_rt");
const migrationUrl = requireLocalUrl(
  "MATCHING_MIGRATION_DATABASE_URL",
  "matching_mig",
);

/** RabbitMQ of the local Compose project, or undefined when it is not configured. */
function localRabbitUrl(): string | undefined {
  const explicit = process.env["RABBITMQ_URL"];
  const url =
    explicit !== undefined && explicit !== ""
      ? explicit
      : process.env["RABBITMQ_DEFAULT_USER"] !== undefined &&
          process.env["RABBITMQ_DEFAULT_PASS"] !== undefined
        ? `amqp://${encodeURIComponent(process.env["RABBITMQ_DEFAULT_USER"])}:${encodeURIComponent(process.env["RABBITMQ_DEFAULT_PASS"])}@127.0.0.1:${process.env["RABBITMQ_PORT"] ?? "5672"}`
        : undefined;
  if (url === undefined) return undefined;
  if (!LOOPBACK.has(new URL(url).hostname)) {
    fail("RABBITMQ_URL points to a non-local host; refusing to run");
  }
  return url;
}

interface PgClient {
  connect(): Promise<void>;
  query(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
  end(): Promise<void>;
}
interface PgModule {
  Client: new (config: { connectionString: string }) => PgClient;
}
const pg = createRequire(import.meta.url)("pg") as PgModule;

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

function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ server: Server; port: number }> {
  return new Promise((resolveListen) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      resolveListen({
        server,
        port: (server.address() as AddressInfo).port,
      });
    });
  });
}

function claimsOf(authorization: string | undefined): {
  audience?: string;
  scopes?: string[];
} {
  const match = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(authorization ?? "");
  if (match?.[1] === undefined) return {};
  try {
    return JSON.parse(
      Buffer.from(match[1].split(".")[1] ?? "", "base64url").toString("utf8"),
    ) as { audience?: string; scopes?: string[] };
  } catch {
    return {};
  }
}

/** Removes the synthetic rows. Idempotent. The policy needs the immutability trigger off for one transaction. */
async function cleanSyntheticRows(ids: {
  donationId: string;
  organizationId: string;
}): Promise<void> {
  const client = new pg.Client({
    connectionString: connectionStringWithoutSchema(migrationUrl),
  });
  await client.connect();
  try {
    await client.query(
      "DELETE FROM matching.donation_projection WHERE donation_id = $1::uuid",
      [ids.donationId],
    );
    await client.query(
      "DELETE FROM matching.ngo_projection WHERE organization_id = $1::uuid",
      [ids.organizationId],
    );
    await client.query("BEGIN");
    try {
      await client.query(
        "ALTER TABLE matching.policy_version DISABLE TRIGGER policy_version_immutable",
      );
      await client.query(
        "DELETE FROM matching.policy_version WHERE created_by_user_id = $1",
        [CREATED_BY],
      );
      await client.query(
        "ALTER TABLE matching.policy_version ENABLE TRIGGER policy_version_immutable",
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally {
    await client.end();
  }
}

/** The pg driver does not know Prisma's `schema` parameter. */
function connectionStringWithoutSchema(value: string): string {
  const url = new URL(value);
  url.searchParams.delete("schema");
  return url.toString();
}

async function main(): Promise<void> {
  // 1. Migrate with the migration role (the URL is passed through the environment only).
  console.log("> prisma migrate deploy (matching_mig)");
  const migrate = spawnSync(
    process.execPath,
    [join(root, "tools", "scripts", "db", "migrate.mjs"), "matching"],
    { cwd: root, stdio: "inherit", env: process.env },
  );
  if (migrate.status !== 0)
    fail(`migration exited with ${String(migrate.status)}`);
  record("migrate", true, "migrations applied with matching_mig");

  // 2. Seed synthetic data through the runtime role. Refuse to supersede a real active policy.
  const matching = createMatchingRuntime({ databaseUrl: runtimeUrl });
  const donationId = crypto.randomUUID();
  const organizationId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  let seeded = false;
  const cleanups: (() => Promise<void>)[] = [];
  try {
    const active = await matching.unitOfWork.run((ctx) =>
      ctx.repositories.policyVersions.findActive(),
    );
    if (active !== undefined) {
      throw new Error(
        "a policy version is already active in this database; refusing to supersede it",
      );
    }
    const now = Date.now();
    const at = (hoursFromNow: number): string =>
      new Date(now + hoursFromNow * 3_600_000).toISOString();
    seeded = true;
    await matching.unitOfWork.run(async (ctx) => {
      const created = await ctx.repositories.policyVersions.create({
        createdByUserId: CREATED_BY,
        eligibilityParameters: {
          acceptedCategoryCodes: [CATEGORY],
          serviceAreaRule: { maxRadiusMeters: 10_000 },
          capacityComparisonRule: "UNIT_EXACT",
          handlingStorageMapping: { [TAG]: [CAPABILITY] },
          readinessRequiresFlag: false,
          minimumLeadTimeSeconds: 60,
        },
        scoringWeights: { distance: 1 },
        tieBreakers: [],
        reasonCodeCatalog: Object.fromEntries(
          ELIGIBILITY_REASON_CODES.map((code) => [
            code,
            `${SYNTHETIC}text for ${code}`,
          ]),
        ) as Record<(typeof ELIGIBILITY_REASON_CODES)[number], string>,
      });
      await ctx.repositories.policyVersions.activate(
        created.id,
        CREATED_BY,
        new Date(),
      );
      await ctx.repositories.ngoProjections.upsertIfNewer({
        organizationId,
        aggregateVersion: 1,
        sourceEventAt: at(0),
        organizationType: "NGO",
        verificationStatus: "VERIFIED",
        serviceAreas: [
          {
            kind: "RADIUS",
            centerLat: LAT,
            centerLng: LNG,
            radiusMeters: 5000,
          },
        ],
        capabilityCodes: [CAPABILITY],
        capacityValue: 100,
        capacityUnit: UNIT,
        readinessFlag: true,
      });
      await ctx.repositories.donationProjections.upsertIfNewer({
        donationId,
        aggregateVersion: 1,
        sourceEventAt: at(0),
        listingStatus: "PUBLISHED",
        categoryCode: CATEGORY,
        quantity: 10,
        unit: UNIT,
        collectionDeadline: at(10),
        pickupWindow: { from: at(1), to: at(10) },
        handlingStorageTags: [TAG],
        approxLat: LAT,
        approxLng: LNG,
        approxPrecisionMeters: 500,
      });
    });
    record(
      "seed",
      true,
      "synthetic PolicyVersion, NGO and donation projections",
    );

    // 3. Stubs, then the service.
    const provider = await TestAuthProvider.create();
    const jwks = await listen((req, res) => {
      if (req.url === "/jwks.json") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(provider.jwks()));
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    cleanups.push(
      () =>
        new Promise<void>((done) => {
          jwks.server.closeAllConnections();
          jwks.server.close(() => done());
        }),
    );
    const organizationCalls: { authorized: boolean }[] = [];
    const organization = await listen((req, res) => {
      const claims = claimsOf(req.headers.authorization);
      const authorized =
        claims.audience === "organization-service" &&
        claims.scopes?.includes("organization:read-membership") === true;
      organizationCalls.push({ authorized });
      if (!authorized) {
        res.statusCode = 401;
        res.end();
        return;
      }
      res.setHeader("content-type", "application/json");
      const member = req.url?.includes(userId) === true;
      res.end(
        JSON.stringify({
          accountStatus: "ACTIVE",
          platformRoles:
            req.url?.includes(adminId) === true ? ["PLATFORM_ADMIN"] : [],
          memberships: member
            ? [
                {
                  organizationId,
                  organizationType: "NGO",
                  role: "NGO_ADMIN",
                  organizationStatus: "VERIFIED",
                },
              ]
            : [],
        }),
      );
    });
    cleanups.push(
      () =>
        new Promise<void>((done) => {
          organization.server.closeAllConnections();
          organization.server.close(() => done());
        }),
    );
    const outbound = generateKeyPairSync("ec", {
      namedCurve: "P-256",
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const caller = generateKeyPairSync("ec", {
      namedCurve: "P-256",
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const probe = await listen(() => undefined);
    const port = probe.port;
    await new Promise<void>((done) => probe.server.close(() => done()));

    const rabbit = localRabbitUrl();
    const env: NodeJS.ProcessEnv = {
      PATH: process.env["PATH"],
      SystemRoot: process.env["SystemRoot"],
      NODE_ENV: "development",
      LOG_LEVEL: "warn",
      SERVICE_NAME: "matching-service",
      PORT: String(port),
      MATCHING_DATABASE_URL: runtimeUrl,
      ...(rabbit === undefined ? {} : { RABBITMQ_URL: rabbit }),
      SUPABASE_JWKS_URL: `http://127.0.0.1:${String(jwks.port)}/jwks.json`,
      SUPABASE_JWT_ISSUER: provider.issuer,
      SUPABASE_JWT_AUDIENCE: provider.audience,
      JWT_ALGORITHMS_ALLOWED: "ES256",
      JWKS_CACHE_TTL_SECONDS: "600",
      ORGANIZATION_SERVICE_URL: `http://127.0.0.1:${String(organization.port)}`,
      SERVICE_IDENTITY_PRIVATE_KEY: String(outbound.privateKey),
      SERVICE_IDENTITY_PUBLIC_KEYS: JSON.stringify({
        "reservation-service": caller.publicKey,
      }),
      // Marketplace geo search needs the radius ceiling (OD-02, no default). A smoke-only value.
      MATCHING_GEO_SEARCH_MAX_RADIUS_METERS: "50000",
    };
    const child: ChildProcess = spawn(process.execPath, ["src/server.ts"], {
      cwd: serviceDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let exited = false;
    child.on("exit", () => {
      exited = true;
    });
    let output = "";
    child.stdout?.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr?.on("data", (d: Buffer) => (output += d.toString()));
    cleanups.push(async () => {
      if (exited) return;
      child.kill();
      await new Promise<void>((done) => {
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

    const base = `http://127.0.0.1:${String(port)}`;
    const up = await waitFor(`${base}/health`, 30_000, () => !exited);
    if (!up) {
      console.error(output.slice(-2000));
      throw new Error("service did not start");
    }

    // 4. Checks.
    const health = await fetch(`${base}/health`);
    record("/health", health.status === 200, `status ${String(health.status)}`);
    const ready = await fetch(`${base}/ready`);
    const readyBody = (await ready.json().catch(() => ({}))) as {
      status?: string;
      checks?: Record<string, string>;
    };
    record(
      "/ready",
      ready.status === 200 && readyBody.checks?.["database"] === "up",
      `status ${String(ready.status)}, ${JSON.stringify(readyBody)}`,
    );

    const anonymous = await fetch(`${base}/api/v1/marketplace`);
    record(
      "unauthenticated marketplace rejected",
      anonymous.status === 401,
      `status ${String(anonymous.status)}`,
    );

    const token = await provider.issueToken({ sub: userId });
    const headers = {
      authorization: `Bearer ${token}`,
      "x-active-organization-id": organizationId,
    };
    const search = await fetch(
      `${base}/api/v1/marketplace?categoryCodes=${CATEGORY}&centerLat=${String(LAT)}&centerLng=${String(LNG)}&radiusMeters=2000&limit=10`,
      { headers },
    );
    const searchText = await search.text();
    const searchBody = JSON.parse(searchText) as {
      items?: { donationId: string; approxLocation?: unknown }[];
    };
    const listing = searchBody.items?.find((i) => i.donationId === donationId);
    record(
      "authenticated marketplace round trip",
      search.status === 200 &&
        search.headers.get("cache-control") === "no-store" &&
        listing !== undefined &&
        JSON.stringify(listing.approxLocation) ===
          JSON.stringify({ lat: LAT, lng: LNG }),
      `GET /api/v1/marketplace -> ${String(search.status)}, items=${String(searchBody.items?.length ?? "n/a")}, no-store=${String(search.headers.get("cache-control") === "no-store")}`,
    );
    record(
      "listing holds approximate location only",
      !/address|phone|email|contact|exact/i.test(searchText),
      "no private-looking property in the response",
    );

    const recommendations = await fetch(
      `${base}/api/v1/matches/for-ngo?limit=10`,
      {
        headers,
      },
    );
    const recommendationBody = (await recommendations
      .json()
      .catch(() => ({}))) as {
      type?: string;
      isReservation?: boolean;
      items?: { listing?: { donationId?: string } }[];
    };
    record(
      "recommendation read",
      recommendations.status === 200 &&
        recommendationBody.type === "RECOMMENDATION" &&
        recommendationBody.isReservation === false &&
        recommendationBody.items?.some(
          (i) => i.listing?.donationId === donationId,
        ) === true,
      `GET /api/v1/matches/for-ngo -> ${String(recommendations.status)}`,
    );

    const memberToken = await provider.issueToken({ sub: userId });
    const policies = await fetch(`${base}/api/v1/match-policies`, {
      headers: { authorization: `Bearer ${memberToken}` },
    });
    record(
      "policy routes refuse a non-admin",
      policies.status === 403,
      `status ${String(policies.status)}`,
    );

    const serviceToken = await new ServiceIdentitySigner({
      privateKeyPem: caller.privateKey,
    }).sign(
      {
        caller: "reservation-service",
        audience: "matching-service",
        scopes: ["matching:evaluate"],
      },
      60,
    );
    const evaluate = await fetch(`${base}/internal/v1/eligibility/evaluate`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${serviceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        donation: {
          donationId,
          aggregateVersion: 1,
          listingStatus: "PUBLISHED",
          categoryCode: CATEGORY,
          quantity: 10,
          unit: UNIT,
          collectionDeadline: at(10),
          pickupWindow: { from: at(1), to: at(10) },
          handlingStorageTags: [TAG],
          approxLat: LAT,
          approxLng: LNG,
          approxPrecisionMeters: 500,
        },
        organization: {
          organizationId,
          aggregateVersion: 1,
          organizationType: "NGO",
          verificationStatus: "VERIFIED",
          serviceAreas: [
            {
              kind: "RADIUS",
              centerLat: LAT,
              centerLng: LNG,
              radiusMeters: 5000,
            },
          ],
          capabilityCodes: [CAPABILITY],
          capacityValue: 100,
          capacityUnit: UNIT,
          readinessFlag: true,
        },
        includeScore: true,
      }),
    });
    const evaluateBody = (await evaluate.json().catch(() => ({}))) as {
      result?: { status?: string };
    };
    record(
      "internal evaluate with a service token",
      evaluate.status === 200 &&
        evaluate.headers.get("cache-control") === "no-store" &&
        evaluateBody.result?.status === "ELIGIBLE",
      `POST /internal/v1/eligibility/evaluate -> ${String(evaluate.status)} ${String(evaluateBody.result?.status)}`,
    );
    const userOnInternal = await fetch(
      `${base}/internal/v1/match-policies/active`,
      {
        headers: { authorization: `Bearer ${token}` },
      },
    );
    record(
      "internal route refuses a user token",
      userOnInternal.status === 403,
      `status ${String(userOnInternal.status)}`,
    );

    const metrics = await (await fetch(`${base}/metrics`)).text();
    record(
      "staleness gauge exposed without labels",
      /^matching_projection_refresh_lag_max_seconds [0-9.]+$/m.test(metrics),
      "matching_projection_refresh_lag_max_seconds present",
    );
    record(
      "Organization stub saw only authorized service-token calls",
      organizationCalls.length >= 2 &&
        organizationCalls.every((c) => c.authorized),
      `${String(organizationCalls.length)} calls`,
    );
    if (rabbit !== undefined) {
      record(
        "RabbitMQ reachable",
        readyBody.checks?.["rabbitmq"] === "up",
        `rabbitmq ${String(readyBody.checks?.["rabbitmq"])}`,
      );
    }
    if (checks.some((c) => !c.ok)) {
      console.error("--- service output (last 1500 chars) ---");
      console.error(output.slice(-1500));
    }
  } finally {
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup();
      } catch {
        // best effort: the process exits right after
      }
    }
    try {
      await matching.prisma.$disconnect();
    } catch {
      // ignore
    }
    if (seeded) {
      try {
        await cleanSyntheticRows({ donationId, organizationId });
        record("cleanup", true, "synthetic rows removed");
      } catch (error) {
        record(
          "cleanup",
          false,
          `could not remove synthetic rows (${error instanceof Error ? error.name : "error"})`,
        );
      }
    }
  }
  if (checks.some((c) => !c.ok)) fail("one or more checks failed");
  console.log("SMOKE PASSED");
}

main().catch((error: unknown) => {
  fail(
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : "unexpected error",
  );
});
