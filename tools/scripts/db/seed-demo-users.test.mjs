import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  DEMO_USERS,
  DEMO_ORGANIZATIONS,
  demoSeedRefusal,
  loadOrCreateCredentials,
  makeInitialCredentials,
  provisionDemoAuthUsers,
  saveCredentials,
  seedDemoUsers,
} from "./seed-demo-users.mjs";

const LOCAL_DB = "postgresql://organization_mig:pw@localhost:55432/pantryloop";
const LOCAL_AUTH = "http://localhost:54321";
const UUIDS = DEMO_USERS.map(
  (_, index) =>
    `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
);

test("demo identities cover every application role once", () => {
  assert.deepEqual(
    DEMO_USERS.map((user) => user.role),
    [
      "DONOR_ADMIN",
      "DONOR_STAFF",
      "NGO_ADMIN",
      "NGO_STAFF",
      "DELIVERY_ADMIN",
      "DELIVERY_OPERATOR",
      "PLATFORM_ADMIN",
    ],
  );
  assert.equal(new Set(DEMO_USERS.map((user) => user.email)).size, 7);
  assert.equal(new Set(Object.values(DEMO_ORGANIZATIONS)).size, 3);
});

test("demo passwords are unique and persist only in the local credentials file", () => {
  const directory = mkdtempSync(join(tmpdir(), "pantryloop-demo-"));
  const path = join(directory, "credentials.json");
  try {
    let counter = 0;
    const credentials = makeInitialCredentials(() => {
      counter += 1;
      return `generated-demo-password-${String(counter).padStart(32, "0")}`;
    });
    assert.equal(
      new Set(credentials.map((credential) => credential.password)).size,
      7,
    );
    saveCredentials(credentials, path);
    saveCredentials(credentials, path);
    assert.deepEqual(loadOrCreateCredentials(path), credentials);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), credentials);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("demo role seed executes transactionally with every Auth identity and organization", async () => {
  const calls = [];
  const client = {
    async query(...args) {
      calls.push(args);
    },
  };
  const authUsers = DEMO_USERS.map((user, index) => ({
    ...user,
    userId: UUIDS[index],
  }));
  await seedDemoUsers(
    client,
    "organization SQL; profile SQL; membership SQL; admin SQL; private profile SQL;",
    authUsers,
  );

  assert.deepEqual(
    calls.map(([query]) => query),
    [
      "BEGIN",
      "organization SQL",
      "profile SQL",
      "membership SQL",
      "admin SQL",
      "private profile SQL",
      "COMMIT",
    ],
  );
  const organizationIds = [
    DEMO_ORGANIZATIONS.DONOR,
    DEMO_ORGANIZATIONS.NGO,
    DEMO_ORGANIZATIONS.DELIVERY_PARTNER,
  ];
  assert.deepEqual(calls[1][1], organizationIds);
  assert.deepEqual(calls[2][1], organizationIds);
  assert.deepEqual(calls[3][1], [...UUIDS.slice(0, 6), ...organizationIds]);
  assert.deepEqual(calls[4][1], [UUIDS[6]]);
  assert.deepEqual(calls[5][1], organizationIds);
});

test("the actual demo seed supplies both required profile rows", async () => {
  const statements = [];
  await seedDemoUsers(
    {
      async query(sql, parameters) {
        statements.push({ sql, parameters });
      },
    },
    readFileSync(
      new URL(
        "../../../database/organization/seed-demo-users.sql",
        import.meta.url,
      ),
      "utf8",
    ),
    DEMO_USERS.map((user, index) => ({ ...user, userId: UUIDS[index] })),
  );
  const profiles = statements.filter(({ sql }) =>
    /INSERT INTO organization\.(public_profile|private_profile)/.test(sql),
  );
  assert.equal(profiles.length, 2);
  for (const { parameters } of profiles)
    assert.deepEqual(parameters, Object.values(DEMO_ORGANIZATIONS));
  assert.match(
    profiles.find(({ sql }) => sql.includes("private_profile")).sql,
    /ON CONFLICT \(organization_id\) DO NOTHING/,
  );
});

test("demo role seed rolls back and reports a failed insert", async () => {
  const calls = [];
  const failure = new Error("seed failed");
  const client = {
    async query(query) {
      calls.push(query);
      if (query === "second statement") throw failure;
    },
  };

  await assert.rejects(
    seedDemoUsers(
      client,
      "seed SQL;\nsecond statement;",
      DEMO_USERS.map((user, index) => ({ ...user, userId: UUIDS[index] })),
    ),
    failure,
  );
  assert.deepEqual(calls, [
    "BEGIN",
    "seed SQL",
    "second statement",
    "ROLLBACK",
  ]);
});

test("demo seed requires explicit local opt-in and dedicated Auth credentials", () => {
  assert.match(
    demoSeedRefusal({}, LOCAL_DB, LOCAL_AUTH, "key") ?? "",
    /PANTRYLOOP_ALLOW_DEMO_SEED/,
  );
  assert.match(
    demoSeedRefusal(
      { PANTRYLOOP_ALLOW_DEMO_SEED: "1" },
      LOCAL_DB,
      LOCAL_AUTH,
    ) ?? "",
    /SERVICE_ROLE_KEY/,
  );
  assert.equal(
    demoSeedRefusal(
      { PANTRYLOOP_ALLOW_DEMO_SEED: "1" },
      LOCAL_DB,
      LOCAL_AUTH,
      "test-key",
      LOCAL_AUTH,
      "test-anon-key",
    ),
    null,
  );
  assert.match(
    demoSeedRefusal(
      { PANTRYLOOP_ALLOW_DEMO_SEED: "1" },
      LOCAL_DB,
      LOCAL_AUTH,
      "test-key",
      "http://different-auth:54321",
      "test-anon-key",
    ) ?? "",
    /must match SUPABASE_URL/,
  );
  assert.match(
    demoSeedRefusal(
      {
        PANTRYLOOP_ALLOW_DEMO_SEED: "1",
        NODE_ENV: "production",
      },
      LOCAL_DB,
      LOCAL_AUTH,
      "test-key",
    ) ?? "",
    /production/,
  );
  assert.match(
    demoSeedRefusal(
      { PANTRYLOOP_ALLOW_DEMO_SEED: "1" },
      "postgresql://mig:pw@remote.example/db",
      LOCAL_AUTH,
      "test-key",
    ) ?? "",
    /not local/,
  );
});

test("demo Auth provisioning creates confirmed users without logging credentials", async () => {
  const calls = [];
  const saves = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (init.method === "GET") {
      return Response.json({ users: [] });
    }
    const body = JSON.parse(init.body);
    return Response.json({
      id: UUIDS[calls.filter((call) => call.init.method === "POST").length - 1],
      email: body.email,
    });
  };
  const credentials = DEMO_USERS.map((user, index) => ({
    ...user,
    password: `a-secure-demo-password-${String(index).padStart(32, "0")}`,
    userId: null,
  }));
  const users = await provisionDemoAuthUsers({
    supabaseUrl: LOCAL_AUTH,
    serviceRoleKey: "test-service-role-key",
    credentials,
    save: (snapshot) => saves.push(structuredClone(snapshot)),
    fetchImpl,
  });

  assert.equal(users.length, 7);
  assert.equal(saves.length, 7);
  assert.equal(calls.filter((call) => call.init.method === "POST").length, 7);
  assert.ok(
    calls
      .slice(1)
      .every(
        (call) =>
          call.init.headers.authorization === "Bearer test-service-role-key",
      ),
  );
  assert.ok(
    calls
      .filter((call) => call.init.method === "POST")
      .every((call) => JSON.parse(call.init.body).email_confirm === true),
  );
  assert.deepEqual(
    users.map((user) => user.userId),
    UUIDS,
  );
});

test("demo Auth provisioning updates an existing reserved demo email idempotently", async () => {
  const calls = [];
  let created = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (init.method === "GET") {
      return Response.json({
        users: [{ id: UUIDS[0], email: DEMO_USERS[0].email }],
      });
    }
    if (init.method === "PUT") {
      return Response.json({ id: UUIDS[0] });
    }
    created += 1;
    return Response.json({
      id: UUIDS[created],
      email: DEMO_USERS[created].email,
    });
  };
  const credentials = DEMO_USERS.map((user, index) => ({
    ...user,
    password: `a-secure-demo-password-${String(index).padStart(32, "0")}`,
    userId: UUIDS[index],
  }));
  const users = await provisionDemoAuthUsers({
    supabaseUrl: LOCAL_AUTH,
    serviceRoleKey: "test-service-role-key",
    credentials,
    fetchImpl,
  });

  assert.equal(calls.filter((call) => call.init.method === "PUT").length, 1);
  assert.equal(calls.filter((call) => call.init.method === "POST").length, 6);
  assert.deepEqual(
    users.map((user) => user.userId),
    UUIDS,
  );
});
