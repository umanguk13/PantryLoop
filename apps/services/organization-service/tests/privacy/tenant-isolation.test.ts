import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import { SKIP_REASON } from "../integration/db.ts";
import {
  SECRET,
  buildTenantB,
  startPrivacyApp,
  type PrivacyApp,
  type TenantB,
} from "./privacy-app.ts";

// PL-003 task 15.1. PRV-001, PRV-002, PRV-006, PRV-007, PRV-008, SEC-004, AC-006, AC-029 and the
// testing rule's privacy tests, against the fully composed app (src/app.ts + src/composition.ts).

const code = (r: { json: Record<string, any> }): unknown =>
  r.json["error"]?.code;
const LEGAL = /Legal B-/;

describe(
  "privacy: tenant isolation and public reads",
  { skip: SKIP_REASON },
  () => {
    let app: PrivacyApp;
    let b: TenantB;
    let adminA = "";
    let orgA = "";
    let o = "";

    before(async () => {
      app = await startPrivacyApp();
      adminA = app.user();
      orgA = await app.register(adminA, "NGO", "A");
      b = await buildTenantB(app, "iso");
      o = `/api/v1/organizations/${b.org}`;
    });

    after(async () => {
      await app?.close();
    });

    test("a PENDING organization has no public profile (404, same as a missing one)", async () => {
      const pending = await app.call(adminA, "GET", `${o}/public-profile`);
      const missing = await app.call(
        adminA,
        "GET",
        `/api/v1/organizations/${randomUUID()}/public-profile`,
      );
      assert.equal(pending.status, 404);
      assert.equal(missing.status, 404);
      assert.equal(code(pending), code(missing));
    });

    test("marketplace-style public reads of a VERIFIED organization return no private or exact data", async () => {
      await app.h.admin.query(
        "UPDATE organization.organization SET status = 'VERIFIED' WHERE id = $1",
        [b.org],
      );
      const reads = [
        await app.call(adminA, "GET", `${o}/public-profile`),
        await app.internal(
          `/internal/v1/organizations/${b.org}/eligibility-snapshot`,
        ),
        await app.internal("/internal/v1/organizations/snapshots?limit=100"),
        await app.internal(
          `/internal/v1/organizations/${b.org}/memberships/${b.admin}`,
        ),
        await app.internal(`/internal/v1/users/${b.admin}/membership-snapshot`),
      ];
      for (const r of reads) {
        assert.equal(r.status, 200, r.text);
        for (const value of [
          SECRET.phone,
          SECRET.email,
          SECRET.address,
          SECRET.lat,
          SECRET.lng,
          SECRET.storeLat,
          SECRET.storeLng,
        ]) {
          assert.ok(!r.text.includes(value), `public read leaks ${value}`);
        }
        assert.ok(!LEGAL.test(r.text), "public read leaks the legal name");
        assert.deepEqual(findPrivateData(r.json), []);
      }
      const profile = reads[0];
      assert.ok(profile);
      assert.equal(profile.json["displayName"], `Display B-iso`);
    });

    test("a member's location list is the public shape: approximate coordinates, no exact fields", async () => {
      const list = await app.call(b.staff, "GET", `${o}/locations`);
      assert.equal(list.status, 200, list.text);
      const items = list.json["items"] as Array<Record<string, unknown>>;
      assert.equal(items.length, 2);
      for (const item of items) {
        for (const key of ["exactAddress", "exactLat", "exactLng"]) {
          assert.ok(!(key in item), `public item carries ${key}`);
        }
      }
      // The private site is never published; only the consented storefront shows an address.
      assert.ok(!list.text.includes(SECRET.address));
      assert.ok(!list.text.includes(SECRET.lat));
      assert.ok(!list.text.includes(SECRET.storeLat));
      const store = items.find((i) => i["locationId"] === b.storeLocationId);
      assert.equal(store?.["storefrontAddress"], SECRET.storeAddress);
      const priv = items.find((i) => i["locationId"] === b.privateLocationId);
      assert.equal(priv?.["storefrontAddress"], null);
    });

    // Every route that names an organization. IDs are B's real IDs, so a leak would return real data.
    const routes = (
      id: string,
      t: TenantB,
    ): Array<[string, string, unknown?]> => {
      const x = `/api/v1/organizations/${id}`;
      const cases = `${x}/verification-cases`;
      return [
        ["GET", x],
        ["PATCH", `${x}/profile`, { description: "changed" }],
        ["GET", `${x}/contacts`],
        [
          "POST",
          `${x}/contacts`,
          { name: "Intruder", phone: "+49 123 456 789" },
        ],
        ["PATCH", `${x}/contacts/${t.contactId}`, { name: "Intruder" }],
        ["DELETE", `${x}/contacts/${t.contactId}`],
        ["GET", `${x}/locations`],
        [
          "POST",
          `${x}/locations`,
          { exactAddress: "x", exactLat: 1, exactLng: 1 },
        ],
        ["GET", `${x}/locations/${t.privateLocationId}/private`],
        ["GET", `${x}/locations/${t.storeLocationId}/private`],
        [
          "PUT",
          `${x}/locations/${t.privateLocationId}`,
          { exactAddress: "x", exactLat: 1, exactLng: 1 },
        ],
        [
          "PUT",
          `${x}/locations/${t.privateLocationId}/storefront-designation`,
          { consent: true },
        ],
        [
          "DELETE",
          `${x}/locations/${t.storeLocationId}/storefront-designation`,
        ],
        ["GET", `${x}/invitations`],
        ["POST", `${x}/invitations`, { role: "NGO_ADMIN" }],
        ["DELETE", `${x}/invitations/${t.invitationId}`],
        ["GET", `${x}/members`],
        ["POST", `${x}/members/me/leave`],
        ["PATCH", `${x}/members/${t.membershipId}`, { role: "NGO_ADMIN" }],
        ["DELETE", `${x}/members/${t.membershipId}`],
        ["GET", `${x}/service-areas`],
        [
          "POST",
          `${x}/service-areas`,
          { kind: "RADIUS", center: { lat: 1, lng: 1 }, radiusMeters: 10 },
        ],
        [
          "PUT",
          `${x}/service-areas/${t.serviceAreaId}`,
          { kind: "RADIUS", center: { lat: 1, lng: 1 }, radiusMeters: 10 },
        ],
        ["DELETE", `${x}/service-areas/${t.serviceAreaId}`],
        ["GET", `${x}/capabilities`],
        ["PUT", `${x}/capabilities`, { expectedVersion: 0, codes: [] }],
        ["GET", `${x}/capabilities/versions`],
        ["GET", cases],
        ["POST", cases],
        ["POST", `${cases}/${t.caseId}/submit`],
        ["DELETE", `${cases}/${t.caseId}/documents/${t.documentId}`],
        ["GET", `${cases}/${t.caseId}/documents/${t.documentId}/access`],
        ["GET", `${x}/status-history`],
        ["GET", `${x}/audit-events`],
      ];
    };

    test("NGO A gets the same 404 as for a missing organization on every route, and nothing of B's is read or changed", async () => {
      const ghost = {
        ...b,
        org: randomUUID(),
      };
      const real = routes(b.org, b);
      const baseline = routes(ghost.org, b);
      assert.equal(real.length, baseline.length);
      for (let i = 0; i < real.length; i += 1) {
        const [method, path, body] = real[i] as [string, string, unknown?];
        const [, ghostPath] = baseline[i] as [string, string, unknown?];
        const label = `${method} ${path.replace(b.org, "{B}")}`;
        const r = await app.call(adminA, method, path, body);
        const g = await app.call(adminA, method, ghostPath, body);
        assert.equal(r.status, 404, `${label} -> ${r.status} ${r.text}`);
        assert.equal(g.status, 404, `${label} (ghost) -> ${g.status}`);
        assert.equal(
          code(r),
          code(g),
          `${label}: distinguishable from a missing org`,
        );
        for (const value of Object.values(SECRET)) {
          assert.ok(!r.text.includes(value), `${label} leaks ${value}`);
        }
        assert.ok(!r.text.includes(b.pendingCode), `${label} leaks a code`);
      }
      // Nothing of B's changed.
      const q = async (sql: string) =>
        (await app.h.admin.query(sql, [b.org])).rows[0]?.["n"] as number;
      assert.equal(
        await q(
          "SELECT count(*)::int n FROM organization.private_contact WHERE organization_id = $1",
        ),
        1,
      );
      assert.equal(
        await q(
          "SELECT count(*)::int n FROM organization.location WHERE organization_id = $1",
        ),
        2,
      );
      assert.equal(
        await q(
          "SELECT count(*)::int n FROM organization.membership WHERE organization_id = $1 AND status = 'ACTIVE'",
        ),
        2,
      );
      assert.equal(
        await q(
          "SELECT count(*)::int n FROM organization.invitation WHERE organization_id = $1",
        ),
        2,
      );
      assert.equal(
        await q(
          "SELECT count(*)::int n FROM organization.service_area WHERE organization_id = $1",
        ),
        1,
      );
      assert.equal(
        await q(
          "SELECT count(*)::int n FROM organization.storefront_designation d JOIN organization.location l ON l.id = d.location_id WHERE l.organization_id = $1 AND d.revoked_at IS NULL",
        ),
        1,
      );
      // The denial itself is audited without private data (testing rule: disclosure and denial are audited).
      const denied = await app.h.admin.query(
        "SELECT count(*)::int n FROM organization.audit_event WHERE actor = $1 AND outcome = 'DENIED'",
        [adminA],
      );
      assert.ok((denied.rows[0]?.["n"] as number) >= 1);
    });

    test("an unauthenticated caller and a member of another organization see no tenant data on B's private reads", async () => {
      const anon = await fetch(`${app.base}${o}/contacts`);
      assert.equal(anon.status, 401);
      assert.ok(!(await anon.text()).includes(SECRET.phone));
      // A is a member of its own organization only; using A's id with B's contact id finds nothing.
      const cross = await app.call(
        adminA,
        "PATCH",
        `/api/v1/organizations/${orgA}/contacts/${b.contactId}`,
        { name: "Hijack" },
      );
      assert.equal(cross.status, 404, cross.text);
      const del = await app.call(
        adminA,
        "DELETE",
        `/api/v1/organizations/${orgA}/locations/${b.storeLocationId}/storefront-designation`,
      );
      assert.equal(del.status, 404, del.text);
      const exact = await app.call(
        adminA,
        "GET",
        `/api/v1/organizations/${orgA}/locations/${b.privateLocationId}/private`,
      );
      assert.equal(exact.status, 404, exact.text);
      assert.ok(!exact.text.includes(SECRET.address));
      const row = await app.h.admin.query(
        "SELECT name FROM organization.private_contact WHERE id = $1",
        [b.contactId],
      );
      assert.notEqual(row.rows[0]?.["name"], "Hijack");
      const rev = await app.h.admin.query(
        "SELECT count(*)::int n FROM organization.storefront_designation WHERE location_id = $1 AND revoked_at IS NULL",
        [b.storeLocationId],
      );
      assert.equal(rev.rows[0]?.["n"], 1);
    });

    test("a non-admin member of B cannot read B's contacts, exact location, invitations or verification data (403)", async () => {
      const x = o;
      for (const path of [
        `${x}/contacts`,
        `${x}/locations/${b.privateLocationId}/private`,
        `${x}/invitations`,
        `${x}/verification-cases`,
        `${x}/verification-cases/${b.caseId}/documents/${b.documentId}/access`,
      ]) {
        const r = await app.call(b.staff, "GET", path);
        assert.equal(r.status, 403, `${path} -> ${r.status} ${r.text}`);
        for (const value of Object.values(SECRET)) {
          assert.ok(!r.text.includes(value), `${path} leaks ${value}`);
        }
      }
    });

    test("tenant responses that carry private data are no-store", async () => {
      for (const path of [
        `${o}/contacts`,
        `${o}/locations/${b.privateLocationId}/private`,
        `${o}/invitations`,
        `${o}/members`,
        `${o}`,
        `${o}/verification-cases`,
        `${o}/verification-cases/${b.caseId}/documents/${b.documentId}/access`,
      ]) {
        const r = await app.call(b.admin, "GET", path);
        assert.equal(r.status, 200, `${path} -> ${r.status} ${r.text}`);
        assert.equal(r.cache, "no-store", `${path} cache-control`);
      }
    });

    test("the invitation list never carries a code, and a revoked invitation cannot be accepted", async () => {
      const list = await app.call(b.admin, "GET", `${o}/invitations`);
      assert.equal(list.status, 200, list.text);
      assert.ok(!list.text.includes(b.pendingCode));
      const garbage = await app.call(
        adminA,
        "POST",
        "/api/v1/organizations/invitations/accept",
        { code: "not-a-real-code-0123456789" },
      );
      const revoked = await app.call(
        b.admin,
        "DELETE",
        `${o}/invitations/${b.invitationId}`,
      );
      assert.equal(revoked.status, 200, revoked.text);
      const late = await app.call(
        adminA,
        "POST",
        "/api/v1/organizations/invitations/accept",
        { code: b.pendingCode },
      );
      assert.ok(late.status >= 400 && late.status < 500, late.text);
      assert.equal(late.status, garbage.status);
      assert.equal(code(late), code(garbage));
      const joined = await app.h.admin.query(
        "SELECT count(*)::int n FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [b.org, adminA],
      );
      assert.equal(joined.rows[0]?.["n"], 0);
    });

    test("a removed member loses access on the very next request, with the same still-valid token", async () => {
      assert.equal(
        (await app.call(b.staff, "GET", `${o}/members`)).status,
        200,
      );
      const removed = await app.call(
        b.admin,
        "DELETE",
        `${o}/members/${b.membershipId}`,
      );
      assert.equal(removed.status, 200, removed.text);
      for (const path of [`${o}`, `${o}/members`, `${o}/locations`]) {
        const r = await app.call(b.staff, "GET", path);
        assert.equal(r.status, 404, `${path} -> ${r.status} ${r.text}`);
      }
      const internal = await app.internal(
        `/internal/v1/organizations/${b.org}/memberships/${b.staff}`,
      );
      assert.equal(internal.status, 200, internal.text);
      assert.equal(internal.json["active"], false, internal.text);
    });

    test("a member who leaves, and a demoted admin, lose the corresponding access immediately", async () => {
      const extra = app.user();
      const invite = await app.call(b.admin, "POST", `${o}/invitations`, {
        role: "NGO_ADMIN",
      });
      assert.equal(invite.status, 201, invite.text);
      const accepted = await app.call(
        extra,
        "POST",
        "/api/v1/organizations/invitations/accept",
        { code: invite.json["code"] },
      );
      assert.equal(accepted.status, 200, accepted.text);
      assert.equal((await app.call(extra, "GET", `${o}/contacts`)).status, 200);
      const membershipId = accepted.json["membershipId"] as string;
      const demote = await app.call(
        b.admin,
        "PATCH",
        `${o}/members/${membershipId}`,
        { role: "NGO_STAFF" },
      );
      assert.equal(demote.status, 200, demote.text);
      assert.equal((await app.call(extra, "GET", `${o}/contacts`)).status, 403);
      assert.equal(
        (
          await app.call(
            extra,
            "GET",
            `${o}/locations/${b.privateLocationId}/private`,
          )
        ).status,
        403,
      );
      assert.equal(
        (await app.call(extra, "POST", `${o}/members/me/leave`)).status,
        200,
      );
      assert.equal((await app.call(extra, "GET", `${o}/contacts`)).status, 404);
      assert.equal((await app.call(extra, "GET", `${o}`)).status, 404);
    });

    test("a suspended organization exposes nothing new: private reads of B by A still return 404", async () => {
      await app.h.admin.query(
        "UPDATE organization.organization SET status = 'SUSPENDED', status_before_suspension = 'VERIFIED' WHERE id = $1",
        [b.org],
      );
      const profile = await app.call(adminA, "GET", `${o}/public-profile`);
      assert.equal(profile.status, 404);
      const contacts = await app.call(adminA, "GET", `${o}/contacts`);
      assert.equal(contacts.status, 404);
      assert.ok(!contacts.text.includes(SECRET.phone));
    });

    test("across this suite no log, audit row, outbox event or error body holds a private value", async () => {
      await app.assertNoLeaks();
      // Sanity: the capture is not empty, so the scan above means something.
      const cap = await app.captured();
      assert.ok(cap.logs.length > 0, "no log lines were captured");
      assert.ok(cap.audit.length > 0, "no audit rows were captured");
      assert.ok(cap.outbox.length > 0, "no outbox rows were captured");
      assert.ok(cap.errors.length > 0, "no error bodies were captured");
    });
  },
);
