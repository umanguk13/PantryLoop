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
import { createManageContacts } from "../../src/modules/organization/application/manage-contacts.ts";
import { createContactsRouter } from "../../src/modules/organization/presentation/routes/contacts.router.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 7.3. FR-015, FR-016, PRV-001, SEC-012 through the real router, tenant resolver,
// unit of work, repositories and audit writer on the local PostGIS container.

interface Json {
  id?: string;
  name?: string;
  phone?: string | null;
  email?: string | null;
  items?: { id: string; name: string }[];
  organizationVersion?: number;
  error?: { code: string };
}

describe("private contacts", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  const admin = randomUUID();
  const staff = randomUUID();
  const outsider = randomUUID();
  let orgA = "";
  let orgB = "";

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    orgA = await h.newOrganization(admin);
    orgB = await h.newOrganization(outsider);
    await h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        h.scopeFor(orgA, admin),
        staff,
        "DONOR_STAFF",
      ),
    );
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createContactsRouter({
        auth: {
          authProvider: provider,
          accounts: { findForInternal: () => Promise.resolve(null) },
        },
        memberships: {
          findActiveMembership: async (organizationId, userId) => {
            const m = await h.prisma.membership.findFirst({
              where: { organizationId, userId, status: "ACTIVE" },
              select: {
                role: true,
                organization: { select: { status: true } },
              },
            });
            return m === null
              ? null
              : { role: m.role, organizationStatus: m.organization.status };
          },
        },
        denialAudit: createDenialAuditRecorder(h.uow),
        manageContacts: createManageContacts({ uow: h.uow }),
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
      for (const id of h.orgIds) {
        await h.admin.query(
          "DELETE FROM organization.private_contact WHERE organization_id = $1",
          [id],
        );
      }
      await h.admin.query(
        "DELETE FROM organization.membership WHERE user_id = $1",
        [staff],
      );
      for (const actor of [admin, staff, outsider]) {
        await h.admin.query(
          "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = $1",
          [actor],
        );
        await h.admin.query(
          "DELETE FROM organization.audit_event WHERE actor = $1",
          [actor],
        );
      }
    }
    await h?.close();
  });

  async function call(
    user: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: Json; cache: string | null }> {
    const token = await provider.issueToken({ sub: user });
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-correlation-id": `corr-${h.tag}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      json: (await response.json()) as Json,
      cache: response.headers.get("cache-control"),
    };
  }

  const version = async (id: string): Promise<number> =>
    (
      await h.admin.query(
        "SELECT aggregate_version AS v FROM organization.organization WHERE id = $1",
        [id],
      )
    ).rows[0]?.["v"] as number;

  test("Admin_Role creates, lists, updates and deletes; each change bumps the version", async () => {
    const path = `/api/v1/organizations/${orgA}/contacts`;
    const v0 = await version(orgA);

    const created = await call(admin, "POST", path, {
      name: "Zed Contact",
      phone: "+4915112345678",
      email: "zed@example.org",
    });
    assert.equal(created.status, 201);
    assert.equal(created.cache, "no-store");
    assert.equal(created.json.name, "Zed Contact");
    assert.equal(created.json.organizationVersion, v0 + 1);
    const id = created.json.id as string;

    const listed = await call(admin, "GET", path);
    assert.equal(listed.status, 200);
    assert.equal(listed.cache, "no-store");
    assert.deepEqual(
      listed.json.items?.map((c) => c.id),
      [id],
    );

    const patched = await call(admin, "PATCH", `${path}/${id}`, {
      phone: null,
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.cache, "no-store");
    assert.equal(patched.json.name, "Zed Contact");
    assert.equal(patched.json.phone, null);
    assert.equal(patched.json.email, "zed@example.org");
    assert.equal(patched.json.organizationVersion, v0 + 2);

    const removed = await call(admin, "DELETE", `${path}/${id}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.json.organizationVersion, v0 + 3);
    assert.equal(await version(orgA), v0 + 3);
    assert.deepEqual((await call(admin, "GET", path)).json.items, []);

    // Audit: three SUCCESS rows, none carrying contact values.
    const audit = await h.admin.query(
      "SELECT action, outcome, resource, metadata FROM organization.audit_event WHERE actor = $1 AND action = 'private_contact.change'",
      [admin],
    );
    assert.equal(audit.rowCount, 3);
    const text = JSON.stringify(audit.rows);
    for (const secret of ["Zed", "4915112345678", "zed@example.org"]) {
      assert.ok(!text.includes(secret), `audit leaked ${secret}`);
    }
    const events = await h.admin.query(
      "SELECT payload FROM organization.outbox WHERE payload->'payload'->>'actor' = $1",
      [admin],
    );
    assert.ok(!JSON.stringify(events.rows).includes("zed@example.org"));
  });

  test("AC-007: staff member gets 403 FORBIDDEN on every contact route and nothing changes", async () => {
    const path = `/api/v1/organizations/${orgA}/contacts`;
    const v0 = await version(orgA);
    const any = randomUUID();
    for (const [method, p, body] of [
      ["GET", path, undefined],
      ["POST", path, { name: "X" }],
      ["PATCH", `${path}/${any}`, { name: "X" }],
      ["DELETE", `${path}/${any}`, undefined],
    ] as const) {
      const r = await call(staff, method, p, body);
      assert.equal(r.status, 403, `${method} ${p}`);
      assert.equal(r.json.error?.code, "FORBIDDEN");
    }
    assert.equal(await version(orgA), v0);
  });

  test("AC-006: another tenant's organization and contact ids are 404 with DENIED audit", async () => {
    const own = await call(
      outsider,
      "POST",
      `/api/v1/organizations/${orgB}/contacts`,
      {
        name: "B Contact",
      },
    );
    assert.equal(own.status, 201);
    const bId = own.json.id as string;

    // admin (org A only) addresses org B.
    const crossOrg = await call(
      admin,
      "GET",
      `/api/v1/organizations/${orgB}/contacts`,
    );
    assert.equal(crossOrg.status, 404);
    // admin addresses B's contact id through A's route context.
    const vA = await version(orgA);
    for (const [method, body] of [
      ["PATCH", { name: "Hijack" }],
      ["DELETE", undefined],
    ] as const) {
      const r = await call(
        admin,
        method,
        `/api/v1/organizations/${orgA}/contacts/${bId}`,
        body,
      );
      assert.equal(r.status, 404, method);
      assert.equal(r.json.error?.code, "NOT_FOUND");
    }
    assert.equal(await version(orgA), vA);
    const denied = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1 AND outcome = 'DENIED'",
      [admin],
    );
    assert.ok((denied.rows[0]?.["n"] as number) >= 3);
    // B's contact is untouched.
    const still = await call(
      outsider,
      "GET",
      `/api/v1/organizations/${orgB}/contacts`,
    );
    assert.equal(still.json.items?.[0]?.name, "B Contact");
  });

  test("invalid bodies are VALIDATION_FAILED without echoing values and write nothing", async () => {
    const path = `/api/v1/organizations/${orgA}/contacts`;
    const v0 = await version(orgA);
    const r = await call(admin, "POST", path, {
      name: "N",
      email: "not-an-email-secret",
    });
    assert.equal(r.status, 400);
    assert.equal(r.json.error?.code, "VALIDATION_FAILED");
    assert.ok(!JSON.stringify(r.json).includes("not-an-email-secret"));
    assert.equal(
      (await call(admin, "PATCH", `${path}/${randomUUID()}`, {})).status,
      400,
    );
    assert.equal(await version(orgA), v0);
  });
});
