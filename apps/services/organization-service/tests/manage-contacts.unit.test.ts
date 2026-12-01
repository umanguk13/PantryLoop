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
import type { ManageContacts } from "../src/modules/organization/application/manage-contacts.ts";
import type { OrganizationRole } from "../src/modules/organization/domain/role-compatibility.ts";
import { createContactsRouter } from "../src/modules/organization/presentation/routes/contacts.router.ts";

// PL-003 task 7.3 unit tests: route-level gating, no-store and validation with an in-memory
// ManageContacts, so no database is needed.

const ORG = "11111111-1111-4111-8111-111111111111";
const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STAFF = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("contacts router", () => {
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let created = 0;
  let suspended = false;

  const manageContacts = {
    list: () => Promise.resolve([]),
    create: (_c: unknown, input: { name: string }) => {
      created += 1;
      return Promise.resolve({
        contact: {
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          organizationId: ORG,
          name: input.name,
          phone: null,
          email: null,
          createdAt: new Date(0),
        },
        aggregateVersion: 2,
      });
    },
    update: () => Promise.resolve({ kind: "not_found" as const }),
    remove: () => Promise.resolve({ kind: "not_found" as const }),
  } as unknown as ManageContacts;

  before(async () => {
    provider = await TestAuthProvider.create();
    const roles = new Map<string, OrganizationRole>([
      [ADMIN, "DONOR_ADMIN"],
      [STAFF, "DONOR_STAFF"],
    ]);
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createContactsRouter({
        auth: {
          authProvider: provider,
          accounts: { findForInternal: () => Promise.resolve(null) },
        },
        memberships: {
          findActiveMembership: (_org, userId) => {
            const role = roles.get(userId);
            return Promise.resolve(
              role === undefined
                ? null
                : {
                    role,
                    organizationStatus: suspended ? "SUSPENDED" : "VERIFIED",
                  },
            );
          },
        },
        denialAudit: { recordDenied: () => Promise.resolve() },
        manageContacts,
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

  async function call(user: string, method: string, body?: unknown) {
    const token = await provider.issueToken({ sub: user });
    const r = await fetch(`${base}/api/v1/organizations/${ORG}/contacts`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: r.status,
      cache: r.headers.get("cache-control"),
      json: (await r.json()) as { error?: { code: string } },
    };
  }

  it("creates for an Admin_Role member with no-store", async () => {
    const r = await call(ADMIN, "POST", { name: "Pat" });
    assert.equal(r.status, 201);
    assert.equal(r.cache, "no-store");
  });

  it("rejects staff with 403 before the use case runs", async () => {
    const before = created;
    const r = await call(STAFF, "POST", { name: "Pat" });
    assert.equal(r.status, 403);
    assert.equal(created, before);
  });

  it("rejects unknown fields and bad email without echoing the value", async () => {
    const extra = await call(ADMIN, "POST", { name: "Pat", role: "x" });
    assert.equal(extra.status, 400);
    const bad = await call(ADMIN, "POST", {
      name: "Pat",
      email: "nope-secret",
    });
    assert.equal(bad.status, 400);
    assert.ok(!JSON.stringify(bad.json).includes("nope-secret"));
  });

  it("blocks writes while the organization is SUSPENDED but still allows reads", async () => {
    suspended = true;
    try {
      assert.equal((await call(ADMIN, "POST", { name: "Pat" })).status, 403);
      assert.equal((await call(ADMIN, "GET")).status, 200);
    } finally {
      suspended = false;
    }
  });
});
