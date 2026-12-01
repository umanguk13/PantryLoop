import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "../integration/db.ts";
import { createHarness, type Harness } from "../integration/harness.ts";
import {
  cleanupLifecycle,
  footprint,
  startLifecycleApp,
  type Json,
  type LifecycleApp,
} from "../support/lifecycle-app.ts";

// PL-003 task 15.3. AC-002, AC-032, FR-003, NFR-006, EVT-008 through the composed app: a replayed
// registration creates no second organization, membership, event or audit row.

describe("lifecycle: registration replay", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let app: LifecycleApp;
  const users: string[] = [];
  const newUser = (): string => {
    const id = randomUUID();
    users.push(id);
    return id;
  };

  before(async () => {
    h = await createHarness();
    app = await startLifecycleApp(h);
  });
  after(async () => {
    await app?.close();
    if (h !== undefined) await cleanupLifecycle(h, users);
    await h?.close();
  });

  const body = () => ({
    organizationType: "NGO",
    legalName: `Legal ${h.tag}`,
    displayName: `Display ${h.tag}`,
  });
  const register = (user: string, key: string, payload: unknown = body()) =>
    app.call(user, "POST", "/api/v1/organizations", payload, {
      "idempotency-key": key,
    });
  const track = (r: { json: Json }) => {
    if (typeof r.json["id"] === "string") h.orgIds.push(r.json["id"]);
  };

  test("AC-002 / AC-032: repeated replays return the original body and add no membership, event or audit row", async () => {
    const user = newUser();
    const key = randomUUID();
    const first = await register(user, key);
    track(first);
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const orgId = first.json["id"] as string;
    const before = await footprint(h, orgId, [user]);
    assert.equal(before.memberships, 1);
    assert.equal(before.audit, 1);

    for (let i = 0; i < 3; i += 1) {
      const again = await register(user, key);
      assert.equal(again.status, 201);
      assert.deepEqual(again.json, first.json);
    }
    assert.deepEqual(await footprint(h, orgId, [user]), before);
    const orgs = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
      [user],
    );
    assert.equal(orgs.rows[0]?.["n"], 1);
  });

  test("concurrent replays of one key commit one organization and return one body", async () => {
    const user = newUser();
    const key = randomUUID();
    const results = await Promise.all([
      register(user, key),
      register(user, key),
      register(user, key),
    ]);
    for (const r of results) {
      assert.equal(r.status, 201, JSON.stringify(r.json));
    }
    track(results[0] as { json: Json });
    assert.equal(new Set(results.map((r) => r.json["id"])).size, 1);
    const memberships = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
      [user],
    );
    assert.equal(memberships.rows[0]?.["n"], 1);
    const orgId = results[0]?.json["id"] as string;
    const events = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->>'eventType' = 'OrganizationRegistered' AND payload->>'aggregateId' = $1",
      [orgId],
    );
    assert.equal(events.rows[0]?.["n"], 1);
  });

  test("invalid actor and payload: key reuse with another payload is 422 IDEMPOTENCY_KEY_REUSED, a missing key is 400, and neither writes", async () => {
    const user = newUser();
    const key = randomUUID();
    const first = await register(user, key);
    track(first);
    const orgId = first.json["id"] as string;
    const before = await footprint(h, orgId, [user]);

    const reused = await register(user, key, {
      ...body(),
      displayName: "Another name",
    });
    assert.equal(reused.status, 422);
    assert.equal(reused.json["error"]?.code, "IDEMPOTENCY_KEY_REUSED");

    const missing = await app.call(
      user,
      "POST",
      "/api/v1/organizations",
      body(),
    );
    assert.equal(missing.status, 400);
    assert.equal(missing.json["error"]?.code, "IDEMPOTENCY_KEY_REQUIRED");

    assert.deepEqual(await footprint(h, orgId, [user]), before);
  });

  test("keys are scoped to the user: another user with the same key registers a separate organization", async () => {
    const key = randomUUID();
    const a = await register(newUser(), key);
    const b = await register(newUser(), key);
    track(a);
    track(b);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.notEqual(a.json["id"], b.json["id"]);
  });
});
