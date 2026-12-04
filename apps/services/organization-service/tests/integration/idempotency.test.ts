import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PrismaIdempotencyStore } from "../../src/modules/organization/infrastructure/idempotency/idempotency-store.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 4.7. AC-031 and AC-032 at store level: a replayed Idempotency-Key creates no second
// row and returns the stored response; the same key with a different payload is rejected.
// Also EVT-001/NFR-006: the record commits or rolls back with the state change and its event.

describe("idempotency store in the unit of work", { skip: SKIP_REASON }, () => {
  let h: Harness;
  before(async () => {
    h = await createHarness();
  });
  after(async () => {
    await h?.close();
  });

  /** A create-organization style use case guarded by the idempotency store. */
  async function register(
    userId: string,
    key: string,
    body: unknown,
    failAfterSave = false,
  ) {
    return h.uow.run(async ({ repositories, outbox, tx }) => {
      const store = new PrismaIdempotencyStore(
        (tx as unknown as { client: never }).client,
      );
      const check = await store.check(userId, key, body);
      if (check.kind === "replay")
        return { replayed: true as const, response: check.response };
      const org = await repositories.organizations.createWithFirstAdmin({
        organizationType: "DONOR",
        displayName: `Display ${h.tag}`,
        legalName: `Legal ${h.tag}`,
        creatorUserId: userId,
        creatorRole: "DONOR_ADMIN",
      });
      h.orgIds.push(org.id);
      const event = h.membershipEvent(org.id);
      await outbox.add(event);
      await store.save(userId, key, check.payloadHash, 201, {
        id: org.id,
        eventId: event.eventId,
      });
      if (failAfterSave) throw new Error("late failure");
      return {
        replayed: false as const,
        orgId: org.id,
        eventId: event.eventId,
      };
    });
  }

  const count = async (sql: string, args: unknown[]): Promise<number> =>
    (await h.admin.query(sql, args)).rows[0]?.["n"] as number;

  test("AC-031: a replayed key creates no second organization, event or record, and returns the stored response", async () => {
    const user = `${h.tag}-u1`;
    const key = randomUUID();
    const body = { organizationType: "DONOR", displayName: "A" };
    const first = await register(user, key, body);
    assert.equal(first.replayed, false);
    if (first.replayed) return;

    // Same payload with keys in another order is the same request.
    const second = await register(user, key, {
      displayName: "A",
      organizationType: "DONOR",
    });
    assert.equal(second.replayed, true);
    if (!second.replayed) return;
    assert.equal(second.response.status, 201);
    assert.deepEqual(second.response.body, {
      id: first.orgId,
      eventId: first.eventId,
    });

    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
        [user],
      ),
      1,
    );
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.idempotency_record WHERE user_id = $1 AND key = $2",
        [user, key],
      ),
      1,
    );
    assert.equal(await h.outboxCount(first.eventId), 1);
  });

  test("AC-032: the same key with a different payload is rejected and writes nothing", async () => {
    const user = `${h.tag}-u2`;
    const key = randomUUID();
    await register(user, key, { displayName: "A" });
    await assert.rejects(
      register(user, key, { displayName: "B" }),
      (e: unknown) =>
        (e as { code?: string }).code === "IDEMPOTENCY_KEY_REUSED",
    );
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
        [user],
      ),
      1,
    );
  });

  test("keys are scoped per user: the same key from another user is a new request", async () => {
    const key = randomUUID();
    const a = await register(`${h.tag}-u3a`, key, { displayName: "A" });
    const b = await register(`${h.tag}-u3b`, key, { displayName: "A" });
    assert.equal(a.replayed, false);
    assert.equal(b.replayed, false);
  });

  test("a failure after save rolls back the record, the state change and the event", async () => {
    const user = `${h.tag}-u4`;
    const key = randomUUID();
    await assert.rejects(
      register(user, key, { displayName: "A" }, true),
      /late failure/,
    );
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.idempotency_record WHERE user_id = $1",
        [user],
      ),
      0,
    );
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
        [user],
      ),
      0,
    );
    // The key is still usable afterwards.
    const retry = await register(user, key, { displayName: "A" });
    assert.equal(retry.replayed, false);
  });

  test("concurrent first uses of one key: one wins, the other is retried into a replay", async () => {
    const user = `${h.tag}-u5`;
    const key = randomUUID();
    const results = await Promise.all([
      register(user, key, { displayName: "A" }),
      register(user, key, { displayName: "A" }),
    ]);
    assert.equal(results.filter((r) => !r.replayed).length, 1);
    assert.equal(results.filter((r) => r.replayed).length, 1);
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
        [user],
      ),
      1,
    );
  });
});
