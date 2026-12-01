import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";
import {
  startAcceptanceApp,
  type AcceptanceApp,
  type Json,
} from "./support/acceptance-app.ts";

// PL-003 task 7.5, contacts. FR-015, FR-016, PRV-001, SEC-012, AC-007 (Admin_Role only). Consolidated
// suite on top of the 7.3 tests: contact values never leave the contact routes.

describe("private contacts (consolidated)", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let app: AcceptanceApp;
  const admin = randomUUID();
  const staff = randomUUID();
  const outsider = randomUUID();
  let org = "";
  const secrets = ["Quentin Contact", "+4915198765432", "quentin@example.org"];

  before(async () => {
    h = await createHarness();
    app = await startAcceptanceApp(h);
    org = await h.newOrganization(admin);
    await h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        h.scopeFor(org, admin),
        staff,
        "DONOR_STAFF",
      ),
    );
  });

  after(async () => {
    app?.server.close();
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

  const path = () => `/api/v1/organizations/${org}/contacts`;

  test("FR-015: Admin_Role creates, updates and deletes; responses are no-store", async () => {
    const created = await app.call(admin, "POST", path(), {
      name: secrets[0],
      phone: secrets[1],
      email: secrets[2],
    });
    assert.equal(created.status, 201);
    assert.equal(created.cache, "no-store");
    const id = created.json["id"] as string;
    const patched = await app.call(admin, "PATCH", `${path()}/${id}`, {
      phone: null,
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.json["phone"], null);
    assert.equal(patched.cache, "no-store");
    assert.equal(
      (await app.call(admin, "DELETE", `${path()}/${id}`)).status,
      200,
    );
  });

  test("FR-016: staff and non-members cannot read or write contacts", async () => {
    const id = (await app.call(admin, "POST", path(), { name: secrets[0] }))
      .json["id"] as string;
    for (const [method, p, payload] of [
      ["GET", path(), undefined],
      ["POST", path(), { name: "X" }],
      ["PATCH", `${path()}/${id}`, { name: "X" }],
      ["DELETE", `${path()}/${id}`, undefined],
    ] as const) {
      const s = await app.call(staff, method, p, payload);
      assert.equal(s.status, 403, `staff ${method}`);
      assert.ok(!JSON.stringify(s.json).includes(secrets[0] as string));
      const o = await app.call(outsider, method, p, payload);
      assert.equal(o.status, 404, `outsider ${method}`);
    }
    const list = await app.call(admin, "GET", path());
    assert.equal(
      (list.json["items"] as Json[]).find((c) => c["id"] === id)?.["name"],
      secrets[0],
    );
  });

  test("PRV-001: contact values appear in no other response, audit row or event", async () => {
    await app.call(admin, "POST", path(), {
      name: secrets[0],
      phone: secrets[1],
      email: secrets[2],
    });
    const others: string[] = [];
    const get = async (user: string, p: string) =>
      others.push(JSON.stringify((await app.call(user, "GET", p)).json));
    await get(admin, `/api/v1/organizations/${org}`);
    await get(staff, `/api/v1/organizations/${org}`);
    await get(admin, "/api/v1/organizations");
    await get(outsider, `/api/v1/organizations/${org}/public-profile`);
    await get(staff, `/api/v1/organizations/${org}/locations`);
    for (const text of others) {
      for (const s of secrets) assert.ok(!text.includes(s), `leaked ${s}`);
    }
    const audit = await h.admin.query(
      "SELECT metadata, resource FROM organization.audit_event WHERE actor = $1",
      [admin],
    );
    const events = await h.admin.query(
      "SELECT payload FROM organization.outbox WHERE payload->'payload'->>'actor' = $1",
      [admin],
    );
    const stored = JSON.stringify([audit.rows, events.rows]);
    for (const s of secrets) assert.ok(!stored.includes(s), `stored ${s}`);
  });

  test("invalid contact bodies are rejected without echoing the value", async () => {
    const r = await app.call(admin, "POST", path(), {
      name: "N",
      email: "bad-email-secret",
    });
    assert.equal(r.status, 400);
    assert.ok(!JSON.stringify(r.json).includes("bad-email-secret"));
  });
});
