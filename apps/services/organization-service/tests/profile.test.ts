import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";
import {
  allKeys,
  startAcceptanceApp,
  type AcceptanceApp,
} from "./support/acceptance-app.ts";

// PL-003 task 7.5, profiles and registration end to end. AC-001, AC-002, AC-003 (registration route
// mounted with the other routers), AC-004, AC-005 (public profile visibility follows the status live).

describe(
  "registration and profile (consolidated)",
  { skip: SKIP_REASON },
  () => {
    let h: Harness;
    let app: AcceptanceApp;
    const users: string[] = [];
    const newUser = (): string => {
      const id = randomUUID();
      users.push(id);
      return id;
    };

    before(async () => {
      h = await createHarness();
      app = await startAcceptanceApp(h);
    });

    after(async () => {
      app?.server.close();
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

    const setStatus = (id: string, status: string) =>
      h.admin.query(
        "UPDATE organization.organization SET status = $2, status_before_suspension = $3 WHERE id = $1",
        [id, status, status === "SUSPENDED" ? "VERIFIED" : null],
      );

    test("AC-001: registering through the full app yields a PENDING organization with the caller as Admin_Role", async () => {
      const user = newUser();
      const r = await app.call(user, "POST", "/api/v1/organizations", {
        organizationType: "NGO",
        legalName: `Legal ${h.tag}`,
        displayName: `Display ${h.tag}`,
      });
      assert.equal(r.status, 201);
      h.orgIds.push(r.json["id"] as string);
      assert.equal(r.json["status"], "PENDING");
      assert.deepEqual(r.json["membership"], {
        userId: user,
        role: "NGO_ADMIN",
        status: "ACTIVE",
      });
    });

    test("AC-004 and AC-005: the public profile follows the status, VERIFIED only, and carries no private field", async () => {
      const admin = newUser();
      const viewer = newUser();
      const id = await h.newOrganization(admin);
      const url = `/api/v1/organizations/${id}/public-profile`;

      for (const status of ["PENDING", "REJECTED", "SUSPENDED"]) {
        await setStatus(id, status);
        const r = await app.call(viewer, "GET", url);
        assert.equal(r.status, 404, status);
      }
      await setStatus(id, "VERIFIED");
      const ok = await app.call(viewer, "GET", url);
      assert.equal(ok.status, 200);
      assert.equal(ok.json["displayName"], `Display ${h.tag}`);
      const keys = allKeys(ok.json);
      for (const hidden of [
        "legalName",
        "status",
        "aggregateVersion",
        "contacts",
        "exactAddress",
        "exactLat",
        "exactLng",
      ]) {
        assert.ok(!keys.has(hidden), `public profile exposes ${hidden}`);
      }
      await setStatus(id, "SUSPENDED");
      assert.equal((await app.call(viewer, "GET", url)).status, 404);
    });

    test("a profile update made by an admin shows in the public profile once VERIFIED, and the legal name stays member-only", async () => {
      const admin = newUser();
      const viewer = newUser();
      const id = await h.newOrganization(admin);
      await setStatus(id, "VERIFIED");
      const patch = await app.call(
        admin,
        "PATCH",
        `/api/v1/organizations/${id}/profile`,
        {
          expectedVersion: 1,
          displayName: "Consolidated Name",
          legalName: "Consolidated Legal GmbH",
          publicLabel: "Open daily",
        },
      );
      assert.equal(patch.status, 200);
      const pub = await app.call(
        viewer,
        "GET",
        `/api/v1/organizations/${id}/public-profile`,
      );
      assert.equal(pub.json["displayName"], "Consolidated Name");
      assert.equal(pub.json["publicLabel"], "Open daily");
      assert.ok(!JSON.stringify(pub.json).includes("Consolidated Legal"));
      const stale = await app.call(
        admin,
        "PATCH",
        `/api/v1/organizations/${id}/profile`,
        { expectedVersion: 1, displayName: "Stale" },
      );
      assert.equal(stale.status, 409);
    });
  },
);
