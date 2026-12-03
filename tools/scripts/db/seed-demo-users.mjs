#!/usr/bin/env node
// LOCAL / DEMO ONLY. Creates Supabase Auth users and matching organization role assignments.
// The service-role key and generated passwords are never logged or sent to the frontend.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { loadDotEnv, root } from "./common.mjs";
import { seedRefusal } from "./seed-demo-platform-admin.mjs";

const DEMO_CREDENTIALS_PATH = join(root, ".demo-credentials.local.json");
const AUTH_PAGE_SIZE = 1000;

export const DEMO_ORGANIZATIONS = Object.freeze({
  DONOR: "00000000-0000-4000-8000-00000000d201",
  NGO: "00000000-0000-4000-8000-00000000d202",
  DELIVERY_PARTNER: "00000000-0000-4000-8000-00000000d203",
});

export const DEMO_USERS = Object.freeze([
  Object.freeze({
    role: "DONOR_ADMIN",
    email: "demo.donor.admin@pantryloop.test",
  }),
  Object.freeze({
    role: "DONOR_STAFF",
    email: "demo.donor.staff@pantryloop.test",
  }),
  Object.freeze({ role: "NGO_ADMIN", email: "demo.ngo.admin@pantryloop.test" }),
  Object.freeze({ role: "NGO_STAFF", email: "demo.ngo.staff@pantryloop.test" }),
  Object.freeze({
    role: "DELIVERY_ADMIN",
    email: "demo.delivery.admin@pantryloop.test",
  }),
  Object.freeze({
    role: "DELIVERY_OPERATOR",
    email: "demo.delivery.operator@pantryloop.test",
  }),
  Object.freeze({
    role: "PLATFORM_ADMIN",
    email: "demo.platform.admin@pantryloop.test",
  }),
]);

const credentialSchema = z
  .array(
    z.object({
      role: z.string(),
      email: z.string().email(),
      password: z.string().min(32),
      userId: z.string().uuid().nullable(),
    }),
  )
  .length(DEMO_USERS.length);

const authUserPageSchema = z.object({
  users: z.array(
    z.object({
      id: z.string().uuid(),
      email: z.string().email().nullable().optional(),
    }),
  ),
});

const authUserResponseSchema = z
  .object({
    id: z.string().uuid().optional(),
    user: z.object({ id: z.string().uuid() }).optional(),
  })
  .transform((value) => value.id ?? value.user?.id);

export function makeInitialCredentials(
  randomPassword = () => randomBytes(32).toString("base64url"),
) {
  return DEMO_USERS.map((user) => ({
    ...user,
    password: randomPassword(),
    userId: null,
  }));
}

export function saveCredentials(credentials, filePath = DEMO_CREDENTIALS_PATH) {
  const temporaryPath = `${filePath}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(credentials, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(temporaryPath, filePath);
}

export function loadOrCreateCredentials(filePath = DEMO_CREDENTIALS_PATH) {
  if (!existsSync(filePath)) {
    const credentials = makeInitialCredentials();
    saveCredentials(credentials, filePath);
    return credentials;
  }
  let credentials;
  try {
    credentials = credentialSchema.parse(
      JSON.parse(readFileSync(filePath, "utf8")),
    );
  } catch {
    throw new Error(
      "Demo credentials file is invalid. Back it up, remove it, and restart to regenerate demo passwords.",
    );
  }
  for (const [index, user] of DEMO_USERS.entries()) {
    const credential = credentials[index];
    if (credential?.role !== user.role || credential.email !== user.email) {
      throw new Error(
        "Demo credentials file does not match the current demo role list.",
      );
    }
  }
  return credentials;
}

function authHeaders(serviceRoleKey) {
  return {
    apikey: serviceRoleKey,
    authorization: `Bearer ${serviceRoleKey}`,
    "content-type": "application/json",
  };
}

async function adminRequest(fetchImpl, baseUrl, serviceRoleKey, path, init) {
  let response;
  try {
    response = await fetchImpl(`${baseUrl}/auth/v1/admin/users${path}`, {
      ...init,
      headers: authHeaders(serviceRoleKey),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    throw new Error(
      `Demo Auth request failed (${error instanceof Error ? error.name : "unknown error"}).`,
    );
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Demo Auth request failed with status ${response.status}.`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error("Demo Auth returned an invalid response.");
  }
}

async function listAuthUsers(fetchImpl, baseUrl, serviceRoleKey) {
  const users = [];
  for (let page = 1; ; page += 1) {
    const response = await adminRequest(
      fetchImpl,
      baseUrl,
      serviceRoleKey,
      `?page=${page}&per_page=${AUTH_PAGE_SIZE}`,
      { method: "GET" },
    );
    let parsed;
    try {
      parsed = authUserPageSchema.parse(response);
    } catch {
      throw new Error("Demo Auth returned an invalid user list.");
    }
    users.push(...parsed.users);
    if (parsed.users.length < AUTH_PAGE_SIZE) return users;
  }
}

function readAuthUserId(response) {
  try {
    const userId = authUserResponseSchema.parse(response);
    if (userId === undefined) throw new Error("missing user id");
    return userId;
  } catch {
    throw new Error("Demo Auth returned an invalid user identity.");
  }
}

export async function provisionDemoAuthUsers({
  supabaseUrl,
  serviceRoleKey,
  credentials,
  save = () => {},
  fetchImpl = fetch,
}) {
  const baseUrl = supabaseUrl.replace(/\/+$/, "");
  const currentUsers = await listAuthUsers(fetchImpl, baseUrl, serviceRoleKey);
  const byEmail = new Map(
    currentUsers
      .filter((user) => user.email !== null && user.email !== undefined)
      .map((user) => [user.email.toLowerCase(), user]),
  );
  const provisioned = [...credentials];

  for (const [index, user] of DEMO_USERS.entries()) {
    const credential = provisioned[index];
    const existing = byEmail.get(user.email);
    const path =
      existing === undefined ? "" : `/${encodeURIComponent(existing.id)}`;
    const response = await adminRequest(
      fetchImpl,
      baseUrl,
      serviceRoleKey,
      path,
      {
        method: existing === undefined ? "POST" : "PUT",
        body: JSON.stringify(
          existing === undefined
            ? {
                email: user.email,
                password: credential.password,
                email_confirm: true,
              }
            : { password: credential.password, email_confirm: true },
        ),
      },
    );
    credential.userId = readAuthUserId(response);
    save(provisioned);
  }
  return provisioned;
}

export async function seedDemoUsers(client, sql, authUsers) {
  const statements = sql
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
  const organizationIds = [
    DEMO_ORGANIZATIONS.DONOR,
    DEMO_ORGANIZATIONS.NGO,
    DEMO_ORGANIZATIONS.DELIVERY_PARTNER,
  ];
  const roleUserIds = DEMO_USERS.map((user) => {
    const authUser = authUsers.find(
      (candidate) => candidate.role === user.role,
    );
    if (authUser?.userId === undefined || authUser.userId === null) {
      throw new Error(`Demo Auth identity missing for ${user.role}.`);
    }
    return authUser.userId;
  });
  const parameters = [
    organizationIds,
    organizationIds,
    [...roleUserIds.slice(0, 6), ...organizationIds],
    [roleUserIds[6]],
    organizationIds,
  ];

  await client.query("BEGIN");
  try {
    for (const [index, statement] of statements.entries()) {
      await client.query(statement, parameters[index]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export function demoSeedRefusal(
  env,
  databaseUrl,
  authUrl,
  serviceRoleKey,
  appAuthUrl,
  anonKey,
) {
  const databaseRefusal = seedRefusal(env, databaseUrl);
  if (databaseRefusal !== null) return databaseRefusal;
  if (!authUrl) return "refusing to run: DEMO_SUPABASE_URL is not set.";
  if (!serviceRoleKey) {
    return "refusing to run: DEMO_SUPABASE_SERVICE_ROLE_KEY is not set.";
  }
  if (!appAuthUrl || !anonKey) {
    return "refusing to run: configure SUPABASE_URL and SUPABASE_ANON_KEY for Gateway login.";
  }
  let parsed;
  let appParsed;
  try {
    parsed = new URL(authUrl);
    appParsed = new URL(appAuthUrl);
  } catch {
    return "refusing to run: Supabase URLs must be valid URLs.";
  }
  const isLoopback = new Set(["localhost", "127.0.0.1", "[::1]"]).has(
    parsed.hostname,
  );
  if (
    (parsed.protocol !== "https:" &&
      !(isLoopback && parsed.protocol === "http:")) ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return "refusing to run: DEMO_SUPABASE_URL must be an HTTPS origin (HTTP is allowed only on loopback).";
  }
  if (appParsed.origin !== parsed.origin) {
    return "refusing to run: DEMO_SUPABASE_URL must match SUPABASE_URL so the seeded users can sign in.";
  }
  return null;
}

async function main() {
  loadDotEnv();
  if (process.env["PANTRYLOOP_ALLOW_DEMO_SEED"] !== "1") {
    return;
  }
  const databaseUrl = process.env["ORGANIZATION_MIGRATION_DATABASE_URL"];
  const authUrl = process.env["DEMO_SUPABASE_URL"];
  const serviceRoleKey = process.env["DEMO_SUPABASE_SERVICE_ROLE_KEY"];
  const appAuthUrl = process.env["SUPABASE_URL"];
  const anonKey = process.env["SUPABASE_ANON_KEY"];
  const refusal = demoSeedRefusal(
    process.env,
    databaseUrl,
    authUrl,
    serviceRoleKey,
    appAuthUrl,
    anonKey,
  );
  if (refusal !== null) {
    throw new Error(refusal);
  }

  const credentials = loadOrCreateCredentials();
  const provisioned = await provisionDemoAuthUsers({
    supabaseUrl: authUrl,
    serviceRoleKey,
    credentials,
    save: saveCredentials,
  });

  const require = createRequire(import.meta.url);
  const pg = require("pg");
  const connectionUrl = new URL(databaseUrl);
  connectionUrl.searchParams.delete("schema");
  const client = new pg.Client({ connectionString: connectionUrl.toString() });
  await client.connect();
  try {
    const sql = readFileSync(
      join(root, "database", "organization", "seed-demo-users.sql"),
      "utf8",
    );
    await seedDemoUsers(client, sql, provisioned);
  } finally {
    await client.end();
  }

  console.log(
    `Seeded ${provisioned.length} local demo logins and role assignments.`,
  );
  console.log(`Credentials: ${DEMO_CREDENTIALS_PATH}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(
      `demo role seed failed: ${error instanceof Error ? error.message : "unknown error"}`,
    );
    process.exit(1);
  });
}
