import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 4.7. EVT-001 (event row commits or rolls back with the state change), SEC-004 and
// NFR-006 (audit rows carry no private data; one transaction per use case).
// Real Prisma client, unit of work, outbox and audit writers against the local PostGIS container.

describe(
  "outbox and audit writers in the unit of work",
  { skip: SKIP_REASON },
  () => {
    let h: Harness;
    before(async () => {
      h = await createHarness();
    });
    after(async () => {
      await h?.close();
    });

    test("EVT-001: the event row exists after commit, with the full envelope and headers", async () => {
      const orgId = randomUUID();
      const event = h.membershipEvent(orgId);
      await h.uow.run(({ outbox }) => outbox.add(event));
      const r = await h.admin.query(
        "SELECT event_type, payload, headers, published_at FROM organization.outbox WHERE event_id = $1",
        [event.eventId],
      );
      assert.equal(r.rowCount, 1);
      assert.equal(r.rows[0]?.["event_type"], "MembershipChanged");
      assert.equal(r.rows[0]?.["published_at"], null);
      const stored = r.rows[0]?.["payload"] as {
        eventId?: string;
        payload?: { organizationId?: string };
      };
      assert.equal(stored.eventId, event.eventId);
      assert.equal(stored.payload?.organizationId, orgId);
    });

    test("EVT-001: no event row after rollback", async () => {
      const event = h.membershipEvent(randomUUID());
      await assert.rejects(
        h.uow.run(async ({ outbox }) => {
          await outbox.add(event);
          throw new Error("boom");
        }),
        /boom/,
      );
      assert.equal(await h.outboxCount(event.eventId), 0);
    });

    test("EVT-001: state change and event commit together, and roll back together", async () => {
      const user = `${h.tag}-creator`;
      let rolledBackOrg = "";
      const event = h.membershipEvent(randomUUID());
      await assert.rejects(
        h.uow.run(async ({ repositories, outbox }) => {
          const org = await repositories.organizations.createWithFirstAdmin({
            organizationType: "DONOR",
            displayName: `Display ${h.tag}`,
            legalName: `Legal ${h.tag}`,
            creatorUserId: user,
            creatorRole: "DONOR_ADMIN",
          });
          rolledBackOrg = org.id;
          await outbox.add(event);
          throw new Error("abort");
        }),
        /abort/,
      );
      const org = await h.admin.query(
        "SELECT 1 FROM organization.organization WHERE id = $1",
        [rolledBackOrg],
      );
      assert.equal(org.rowCount, 0);
      assert.equal(await h.outboxCount(event.eventId), 0);

      const committed = h.membershipEvent(randomUUID());
      const orgId = await h.uow.run(async ({ repositories, outbox }) => {
        const created = await repositories.organizations.createWithFirstAdmin({
          organizationType: "DONOR",
          displayName: `Display ${h.tag}`,
          legalName: `Legal ${h.tag}`,
          creatorUserId: user,
          creatorRole: "DONOR_ADMIN",
        });
        await outbox.add(committed);
        return created.id;
      });
      h.orgIds.push(orgId);
      assert.equal(
        (
          await h.admin.query(
            "SELECT 1 FROM organization.organization WHERE id = $1",
            [orgId],
          )
        ).rowCount,
        1,
      );
      assert.equal(await h.outboxCount(committed.eventId), 1);
    });

    test("an invalid payload is rejected before any row is written", async () => {
      const event = h.membershipEvent(randomUUID());
      const bad = {
        ...event,
        payload: { ...event.payload, role: "NOT_A_ROLE" },
      };
      await assert.rejects(h.uow.run(({ outbox }) => outbox.add(bad)));
      assert.equal(await h.outboxCount(event.eventId), 0);
    });

    test("audit: row and AuditEventRecorded event commit together", async () => {
      const actor = `${h.tag}-actor-commit`;
      await h.uow.run(({ audit }) =>
        audit.record({
          actor,
          action: "membership.remove",
          resource: `organization:${randomUUID()}`,
          outcome: "SUCCESS",
        }),
      );
      const a = await h.admin.query(
        "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1",
        [actor],
      );
      const o = await h.admin.query(
        "SELECT count(*)::int AS n FROM organization.outbox WHERE event_type = 'AuditEventRecorded' AND payload->'payload'->>'actor' = $1",
        [actor],
      );
      assert.equal(a.rows[0]?.["n"], 1);
      assert.equal(o.rows[0]?.["n"], 1);
    });

    test("audit: nothing persists after rollback", async () => {
      const actor = `${h.tag}-actor-rollback`;
      await assert.rejects(
        h.uow.run(async ({ audit }) => {
          await audit.record({
            actor,
            action: "membership.remove",
            resource: "organization:x",
            outcome: "SUCCESS",
          });
          throw new Error("nope");
        }),
        /nope/,
      );
      const a = await h.admin.query(
        "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1",
        [actor],
      );
      const o = await h.admin.query(
        "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->'payload'->>'actor' = $1",
        [actor],
      );
      assert.equal(a.rows[0]?.["n"], 0);
      assert.equal(o.rows[0]?.["n"], 0);
    });

    test("SEC-004: audit rows and audit events carry no private data", async () => {
      const actor = `${h.tag}-actor-private`;
      const email = "jane.doe@example.org";
      const phone = "+1 415 555 0100";
      const legalName = `Sunrise Legal Name ${h.tag}`;
      const orgId = randomUUID();
      await h.uow.run(async ({ audit }) => {
        await audit.record({
          actor,
          action: "invitation.create",
          resource: `organization:${orgId}`,
          outcome: "SUCCESS",
          metadata: {
            organizationId: orgId,
            invitationId: randomUUID(),
            role: "DONOR_STAFF",
            // Not allowlisted for this action, or private-looking: all must be dropped.
            email,
            contactEmail: email,
            phone,
            legalName,
            addressLine1: "1 Main Street",
            invitationCode: "SECRET-CODE-123",
            freeText: "please call me",
            nested: { email },
          },
        });
        // Allowlisted key, private-looking value: dropped by the value guard.
        await audit.record({
          actor,
          action: "membership.remove",
          resource: `organization:${orgId}`,
          outcome: "SUCCESS",
          metadata: { targetUserId: email, role: "DONOR_STAFF" },
        });
      });

      const rows = await h.admin.query(
        "SELECT action, metadata FROM organization.audit_event WHERE actor = $1 ORDER BY action",
        [actor],
      );
      assert.equal(rows.rowCount, 2);
      const invite = rows.rows.find((r) => r["action"] === "invitation.create");
      assert.deepEqual(Object.keys(invite?.["metadata"] as object).sort(), [
        "invitationId",
        "organizationId",
        "role",
      ]);
      const remove = rows.rows.find((r) => r["action"] === "membership.remove");
      assert.deepEqual(remove?.["metadata"], { role: "DONOR_STAFF" });

      const events = await h.admin.query(
        "SELECT payload FROM organization.outbox WHERE event_type = 'AuditEventRecorded' AND payload->'payload'->>'actor' = $1",
        [actor],
      );
      assert.equal(events.rowCount, 2);
      for (const e of events.rows) {
        assert.ok(
          !("metadata" in (e["payload"] as { payload: object }).payload),
          "event payload has no metadata",
        );
      }

      const everything = JSON.stringify([rows.rows, events.rows]);
      for (const secret of [
        email,
        phone,
        legalName,
        "1 Main Street",
        "SECRET-CODE-123",
        "please call me",
      ]) {
        assert.ok(
          !everything.includes(secret),
          `audit data must not contain ${secret}`,
        );
      }
    });
  },
);
