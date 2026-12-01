/**
 * Task 7.1 unit tests: registration route validation and use case wiring that needs no database
 * (AC-003, FR-002, FR-005, FR-006, API-003), plus the admin-role derivation (FR-040).
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { adminRoleForType } from "../src/modules/organization/application/register-organization.ts";
import type { RegisterOrganization } from "../src/modules/organization/application/register-organization.ts";
import { createOrganizationsRouter } from "../src/modules/organization/presentation/routes/organizations.router.ts";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DISABLED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const VALID = {
  organizationType: "DONOR",
  legalName: "Legal Name Ltd",
  displayName: "Corner Bakery",
};

describe("registration route (no database)", () => {
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let calls: unknown[] = [];

  before(async () => {
    provider = await TestAuthProvider.create();
    const registerOrganization: RegisterOrganization = (input) => {
      calls.push(input);
      return Promise.resolve({
        status: 201,
        replayed: false,
        body: {
          id: "11111111-1111-4111-8111-111111111111",
          organizationType: input.body.organizationType,
          status: "PENDING",
          aggregateVersion: 1,
          legalName: input.body.legalName,
          displayName: input.body.displayName,
          publicLabel: null,
          description: null,
          membership: {
            userId: input.userId,
            role: adminRoleForType(input.body.organizationType),
            status: "ACTIVE",
          },
          createdAt: new Date(0).toISOString(),
        },
      });
    };
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createOrganizationsRouter({
        auth: {
          authProvider: provider,
          accounts: {
            findForInternal: (userId: string) =>
              Promise.resolve(
                userId === DISABLED ? { status: "DISABLED" } : null,
              ),
          },
        },
        registerOrganization,
      }),
    );
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(() => {
    server.close();
  });

  async function post(
    body: unknown,
    options: { sub?: string; key?: string | null; raw?: string } = {},
  ): Promise<{
    status: number;
    json: Record<string, unknown>;
    text: string;
    headers: Headers;
  }> {
    const token = await provider.issueToken({ sub: options.sub ?? USER });
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };
    if (options.key !== null)
      headers["idempotency-key"] = options.key ?? "key-1";
    const response = await fetch(`${base}/api/v1/organizations`, {
      method: "POST",
      headers,
      body: options.raw ?? JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      text,
      headers: response.headers,
      json: JSON.parse(text) as Record<string, unknown>,
    };
  }

  const code = (r: { json: Record<string, unknown> }): unknown =>
    (r.json["error"] as { code?: unknown } | undefined)?.code;

  it("derives the Admin_Role from the type (FR-040)", () => {
    assert.equal(adminRoleForType("DONOR"), "DONOR_ADMIN");
    assert.equal(adminRoleForType("NGO"), "NGO_ADMIN");
    assert.equal(adminRoleForType("DELIVERY_PARTNER"), "DELIVERY_ADMIN");
  });

  it("AC-003: a missing Idempotency-Key is 400 IDEMPOTENCY_KEY_REQUIRED and calls nothing", async () => {
    calls = [];
    const r = await post(VALID, { key: null });
    assert.equal(r.status, 400);
    assert.equal(code(r), "IDEMPOTENCY_KEY_REQUIRED");
    assert.equal(calls.length, 0);
  });

  it("FR-005: an invalid type is VALIDATION_FAILED with field issues that do not echo the value", async () => {
    calls = [];
    const r = await post({ ...VALID, organizationType: "SECRET-TYPE-XYZ" });
    assert.equal(r.status, 400);
    assert.equal(code(r), "VALIDATION_FAILED");
    assert.ok(!r.text.includes("SECRET-TYPE-XYZ"));
    assert.ok(r.text.includes("organizationType"));
    assert.equal(calls.length, 0);
  });

  it("rejects missing names, unknown fields and a malformed body", async () => {
    calls = [];
    assert.equal(
      code(await post({ organizationType: "NGO" })),
      "VALIDATION_FAILED",
    );
    assert.equal(
      code(await post({ ...VALID, role: "NGO_ADMIN" })),
      "VALIDATION_FAILED",
    );
    assert.equal(
      code(await post(null, { raw: "{not json" })),
      "VALIDATION_FAILED",
    );
    assert.equal(calls.length, 0);
  });

  it("FR-006: a DISABLED account is 403 FORBIDDEN and calls nothing", async () => {
    calls = [];
    const r = await post(VALID, { sub: DISABLED });
    assert.equal(r.status, 403);
    assert.equal(code(r), "FORBIDDEN");
    assert.equal(calls.length, 0);
  });

  it("returns 201 with no-store and passes user, key and trimmed body to the use case", async () => {
    calls = [];
    const r = await post(
      { ...VALID, displayName: "  Corner Bakery  " },
      { key: "abc" },
    );
    assert.equal(r.status, 201);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(calls.length, 1);
    const call = calls[0] as {
      userId: string;
      idempotencyKey: string;
      body: { displayName: string };
    };
    assert.equal(call.userId, USER);
    assert.equal(call.idempotencyKey, "abc");
    assert.equal(call.body.displayName, "Corner Bakery");
  });

  it("requires authentication", async () => {
    const response = await fetch(`${base}/api/v1/organizations`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "k" },
      body: JSON.stringify(VALID),
    });
    assert.equal(response.status, 401);
  });
});
