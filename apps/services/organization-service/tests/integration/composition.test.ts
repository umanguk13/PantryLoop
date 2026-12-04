import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  InMemoryServiceIdentityVerifier,
  TestAuthProvider,
  loadConfig,
} from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import { buildOrganizationComposition } from "../../src/composition.ts";
import type { OrganizationComposition } from "../../src/composition.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { ORGANIZATION_SERVICE_AUDIENCE } from "../../src/modules/organization/presentation/middleware/internal-auth.middleware.ts";
import { SCOPE_READ_MEMBERSHIP } from "../../src/modules/organization/presentation/routes/internal.router.ts";
import { buildDependencyChecks } from "../../src/observability/dependency-checks.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { RT_URL, SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 14.1. The production composition root against the local PostGIS container: real
// Prisma client, unit of work, repositories, writers and the production tenant membership lookup.
// Only the token provider and the service-token verifier are test doubles.
describe("composition root on a real database", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let composition: OrganizationComposition;
  let server: Server;
  let base = "";
  let provider: TestAuthProvider;
  const verifier = new InMemoryServiceIdentityVerifier();
  const owner = randomUUID();
  const stranger = randomUUID();
  const serviceToken = "composition-test-service-token";
  let orgId = "";

  const call = async (
    user: string,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; json: Record<string, any> }> => {
    const token = await provider.issueToken({ sub: user });
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return {
      status: res.status,
      json: (text ? JSON.parse(text) : {}) as Record<string, any>,
    };
  };

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    verifier.issue(serviceToken, {
      caller: "reservation-service",
      audience: ORGANIZATION_SERVICE_AUDIENCE,
      scopes: [SCOPE_READ_MEMBERSHIP],
      // The in-memory double compares against Date.now() (milliseconds).
      expiresAt: Date.now() + 600_000,
    });
    const config = loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "organization-service",
      PORT: "3001",
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      ORGANIZATION_DATABASE_URL: RT_URL as string,
    });
    const { logger, metrics } = createObservability(config);
    // The harness owns the Prisma client lifecycle; the composition is built on the same pool.
    composition = buildOrganizationComposition(config, logger, {
      authProvider: provider,
      serviceIdentityVerifier: verifier,
      prisma: h.prisma,
    });
    const app = createApp({
      config,
      logger,
      metrics,
      checks: buildDependencyChecks(config),
      isShuttingDown: () => false,
      organization: composition,
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server.closeAllConnections();
    server.close();
    await composition.close();
    const users = [owner, stranger];
    if (orgId !== "") {
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = $1",
        [orgId],
      );
      h.orgIds.push(orgId);
    }
    await h.admin.query(
      "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
      [users],
    );
    await h.admin.query(
      "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
      [users],
    );
    await h.admin.query(
      "DELETE FROM organization.idempotency_record WHERE user_id = ANY($1::text[])",
      [users],
    );
    await h.close();
  });

  test("reports a database client and mounts every router", () => {
    assert.equal(composition.databaseConfigured, true);
    assert.equal(composition.routers.length, 12);
  });

  test("registers an organization and the owner reads it through the production tenant lookup", async () => {
    const created = await call(
      owner,
      "POST",
      "/api/v1/organizations",
      {
        organizationType: "NGO",
        legalName: `Legal ${h.tag}`,
        displayName: `Display ${h.tag}`,
      },
      { "idempotency-key": randomUUID() },
    );
    assert.equal(created.status, 201, JSON.stringify(created.json));
    orgId = (created.json["id"] ?? created.json["organizationId"]) as string;
    assert.match(orgId, /^[0-9a-f-]{36}$/);

    const read = await call(owner, "GET", `/api/v1/organizations/${orgId}`);
    assert.equal(read.status, 200, JSON.stringify(read.json));
    const members = await call(
      owner,
      "GET",
      `/api/v1/organizations/${orgId}/members`,
    );
    assert.equal(members.status, 200, JSON.stringify(members.json));
  });

  test("a user with no membership gets the same 404 as for a missing organization", async () => {
    const other = await call(stranger, "GET", `/api/v1/organizations/${orgId}`);
    const missing = await call(
      stranger,
      "GET",
      `/api/v1/organizations/${randomUUID()}`,
    );
    assert.equal(other.status, 404);
    assert.equal(missing.status, 404);
    assert.deepEqual(other.json["error"]?.code, missing.json["error"]?.code);
  });

  test("a disabled account is refused on a protected route", async () => {
    const disabled = randomUUID();
    await h.admin.query(
      "INSERT INTO organization.account_status (user_id, status, changed_by_user_id) VALUES ($1, 'DISABLED', $1)",
      [disabled],
    );
    try {
      const res = await call(disabled, "GET", "/api/v1/organizations");
      assert.equal(res.status, 403);
    } finally {
      await h.admin.query(
        "DELETE FROM organization.account_status WHERE user_id = $1",
        [disabled],
      );
    }
  });

  test("internal membership read works with a scoped service token and rejects a user token", async () => {
    const path = `/internal/v1/organizations/${orgId}/memberships/${owner}`;
    const ok = await fetch(`${base}${path}`, {
      headers: { authorization: `Bearer ${serviceToken}` },
    });
    assert.equal(ok.status, 200);
    const userToken = await provider.issueToken({ sub: owner });
    const rejected = await fetch(`${base}${path}`, {
      headers: { authorization: `Bearer ${userToken}` },
    });
    assert.equal(rejected.status, 401);
  });

  test("an unauthorized read leaves a DENIED audit row (the denial recorder is wired)", async () => {
    const res = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1 AND outcome = 'DENIED'",
      [stranger],
    );
    assert.ok((res.rows[0]?.["n"] as number) >= 1);
  });
});
