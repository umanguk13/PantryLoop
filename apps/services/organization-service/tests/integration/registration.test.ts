import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { createRegisterOrganization } from "../../src/modules/organization/application/register-organization.ts";
import { createOrganizationsRouter } from "../../src/modules/organization/presentation/routes/organizations.router.ts";
import { createAuditWriter } from "../../src/modules/organization/infrastructure/audit/audit-writer.ts";
import { createOutboxWriter } from "../../src/modules/organization/infrastructure/outbox/outbox-writer.ts";
import { createRepositories } from "../../src/modules/organization/infrastructure/prisma/repositories.ts";
import { createUnitOfWork } from "../../src/modules/organization/infrastructure/prisma/unit-of-work.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 7.1. AC-001 to AC-003, FR-004, FR-006, FR-007 through the real router, unit of work,
// repositories, idempotency store, audit writer and outbox writer on the local PostGIS container.

interface ResponseJson {
  id?: string;
  status?: string;
  organizationType?: string;
  membership?: unknown;
  error: { code: string };
}

describe("organization registration", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  const users: string[] = [];
  const newUser = (): string => {
    const id = randomUUID();
    users.push(id);
    return id;
  };
  const DISABLED_USER = newUser();
  const disabledUser = () => DISABLED_USER;

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    // Other integration files hit the same tables in parallel under SERIALIZABLE, so allow more retries.
    const uow = createUnitOfWork(
      h.prisma,
      {
        createRepositories,
        createAuditWriter: (tx, outbox) => createAuditWriter(tx, outbox),
        createOutboxWriter: (tx) => createOutboxWriter(tx),
      },
      { maxAttempts: 10 },
    );
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createOrganizationsRouter({
        auth: {
          authProvider: provider,
          accounts: {
            findForInternal: (userId: string) =>
              Promise.resolve(
                userId === disabledUser() ? { status: "DISABLED" } : null,
              ),
          },
        },
        registerOrganization: createRegisterOrganization({ uow }),
      }),
    );
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    if (h !== undefined) {
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
        [h.orgIds],
      );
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
    }
    await h?.close();
  });

  async function post(
    user: string,
    body: unknown,
    key: string | null,
  ): Promise<{ status: number; json: ResponseJson }> {
    const token = await provider.issueToken({ sub: user });
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-correlation-id": `corr-${h.tag}`,
    };
    if (key !== null) headers["idempotency-key"] = key;
    const response = await fetch(`${base}/api/v1/organizations`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      json: (await response.json()) as ResponseJson,
    };
  }

  const body = (type = "DONOR") => ({
    organizationType: type,
    legalName: `Legal ${h?.tag}`,
    displayName: `Display ${h?.tag}`,
    description: "Neighbourhood bakery",
  });

  async function rows(sql: string, args: unknown[]): Promise<number> {
    return (await h.admin.query(sql, args)).rows[0]?.["n"] as number;
  }

  const track = (r: { json: ResponseJson }) => {
    if (typeof r.json.id === "string") h.orgIds.push(r.json.id);
  };

  test("AC-001 and FR-007: 201, PENDING, caller is Admin_Role member, profiles, audit and event written together", async () => {
    const user = newUser();
    const r = await post(user, body("NGO"), randomUUID());
    track(r);
    assert.equal(r.status, 201);
    assert.equal(r.json.status, "PENDING");
    assert.equal(r.json.organizationType, "NGO");
    assert.deepEqual(r.json.membership, {
      userId: user,
      role: "NGO_ADMIN",
      status: "ACTIVE",
    });
    const id = r.json.id as string;

    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = $2 AND role = 'NGO_ADMIN' AND status = 'ACTIVE'",
        [id, user],
      ),
      1,
    );
    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.public_profile WHERE organization_id = $1",
        [id],
      ),
      1,
    );
    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.private_profile WHERE organization_id = $1 AND legal_name = $2",
        [id, `Legal ${h.tag}`],
      ),
      1,
    );
    const audit = await h.admin.query(
      "SELECT action, outcome, correlation_id, metadata FROM organization.audit_event WHERE actor = $1",
      [user],
    );
    assert.equal(audit.rowCount, 1);
    assert.equal(audit.rows[0]?.["action"], "organization.register");
    assert.equal(audit.rows[0]?.["correlation_id"], `corr-${h.tag}`);
    assert.ok(!JSON.stringify(audit.rows[0]?.["metadata"]).includes("Legal"));

    const events = await h.admin.query(
      "SELECT payload FROM organization.outbox WHERE payload->>'eventType' = 'OrganizationRegistered' AND payload->>'aggregateId' = $1",
      [id],
    );
    assert.equal(events.rowCount, 1);
    const envelope = events.rows[0]?.["payload"] as Record<string, unknown>;
    assert.equal(envelope["correlationId"], `corr-${h.tag}`);
    assert.equal(
      (envelope["payload"] as { registeredByUserId?: string })
        .registeredByUserId,
      user,
    );
    assert.ok(!JSON.stringify(envelope).includes("Legal"));
  });

  test("AC-002: replaying the same request returns the original body and creates nothing new", async () => {
    const user = newUser();
    const key = randomUUID();
    const first = await post(user, body(), key);
    track(first);
    const second = await post(user, body(), key);
    assert.equal(second.status, 201);
    assert.deepEqual(second.json, first.json);
    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
        [user],
      ),
      1,
    );
    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1",
        [user],
      ),
      1,
    );
    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->>'eventType' = 'OrganizationRegistered' AND payload->>'aggregateId' = $1",
        [first.json.id],
      ),
      1,
    );
  });

  test("FR-004: the same key with a different payload is 422 IDEMPOTENCY_KEY_REUSED and writes nothing", async () => {
    const user = newUser();
    const key = randomUUID();
    track(await post(user, body(), key));
    const r = await post(user, { ...body(), displayName: "Another name" }, key);
    assert.equal(r.status, 422);
    assert.equal(r.json.error.code, "IDEMPOTENCY_KEY_REUSED");
    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
        [user],
      ),
      1,
    );
  });

  test("AC-003: a missing key is 400 IDEMPOTENCY_KEY_REQUIRED and writes nothing", async () => {
    const user = newUser();
    const r = await post(user, body(), null);
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, "IDEMPOTENCY_KEY_REQUIRED");
    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
        [user],
      ),
      0,
    );
  });

  test("FR-005: an invalid type is VALIDATION_FAILED and writes nothing", async () => {
    const user = newUser();
    const r = await post(user, body("RESTAURANT"), randomUUID());
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, "VALIDATION_FAILED");
    assert.ok(!JSON.stringify(r.json).includes("RESTAURANT"));
    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
        [user],
      ),
      0,
    );
  });

  test("FR-006: a DISABLED account is 403 FORBIDDEN and writes nothing", async () => {
    const r = await post(disabledUser(), body(), randomUUID());
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, "FORBIDDEN");
    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
        [disabledUser()],
      ),
      0,
    );
  });

  test("concurrent first uses of one key create exactly one organization", async () => {
    const user = newUser();
    const key = randomUUID();
    const [a, b] = await Promise.all([
      post(user, body(), key),
      post(user, body(), key),
    ]);
    track(a);
    track(b);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(a.json.id, b.json.id);
    assert.equal(
      await rows(
        "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
        [user],
      ),
      1,
    );
  });
});
