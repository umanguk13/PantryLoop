import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "../integration/db.ts";
import {
  PURPOSE,
  SECRET,
  buildTenantB,
  privateLocation,
  startPrivacyApp,
  type PrivacyApp,
  type TenantB,
} from "./privacy-app.ts";

// PL-003 task 15.1. Reviewer disclosure (AC-033, PRV-002), signed-URL disclosure (PRV-005),
// storefront consent records (PRV-003), no-store and audit of disclosures (SEC-012), against the
// fully composed app.

const REVIEWER_PURPOSE = "VERIFICATION_REVIEW";

describe(
  "privacy: disclosure, consent and audit",
  { skip: SKIP_REASON },
  () => {
    let app: PrivacyApp;
    let b: TenantB;
    let o = "";
    let reviewer1 = "";
    let reviewer2 = "";
    let adminA = "";

    before(async () => {
      app = await startPrivacyApp();
      adminA = app.user();
      await app.register(adminA, "NGO", "A2");
      b = await buildTenantB(app, "disc");
      o = `/api/v1/organizations/${b.org}`;
      reviewer1 = await app.reviewer();
      reviewer2 = await app.reviewer();
      const submit = await app.call(
        b.admin,
        "POST",
        `${o}/verification-cases/${b.caseId}/submit`,
      );
      assert.equal(submit.status, 200, submit.text);
    });

    after(async () => {
      await app?.close();
    });

    const contactsPath = (): string =>
      `/api/v1/verification-cases/${b.caseId}/private-contacts?purpose=${REVIEWER_PURPOSE}`;

    const auditCount = async (action: string, actor: string): Promise<number> =>
      (
        await app.h.admin.query(
          "SELECT count(*)::int n FROM organization.audit_event WHERE action = $1 AND actor = $2",
          [action, actor],
        )
      ).rows[0]?.["n"] as number;

    test("no reviewer can read contacts before a review has started (case is SUBMITTED)", async () => {
      const r = await app.call(reviewer1, "GET", contactsPath());
      assert.equal(r.status, 403, r.text);
      assert.equal(r.cache, "no-store");
      assert.ok(!r.text.includes(SECRET.phone));
    });

    test("an unassigned reviewer cannot read contacts, even as Platform_Admin", async () => {
      const start = await app.call(
        reviewer1,
        "POST",
        `/api/v1/verification-cases/${b.caseId}/start-review`,
      );
      assert.equal(start.status, 200, start.text);
      const r = await app.call(reviewer2, "GET", contactsPath());
      assert.equal(r.status, 403, r.text);
      assert.equal(r.cache, "no-store");
      for (const value of Object.values(SECRET))
        assert.ok(!r.text.includes(value));
      assert.equal(
        await auditCount("private_contact.admin_read", reviewer2),
        0,
      );
    });

    test("a non-platform user (NGO A admin, B's own admin) cannot use the reviewer contact route", async () => {
      for (const user of [adminA, b.admin]) {
        const r = await app.call(user, "GET", contactsPath());
        assert.ok([401, 403, 404].includes(r.status), `${r.status} ${r.text}`);
        assert.ok(!r.text.includes(SECRET.phone));
        assert.ok(!r.text.includes(SECRET.email));
      }
    });

    test("the assigned reviewer needs the purpose; a wrong or missing purpose is refused and nothing is audited as read", async () => {
      for (const path of [
        `/api/v1/verification-cases/${b.caseId}/private-contacts`,
        `/api/v1/verification-cases/${b.caseId}/private-contacts?purpose=MARKETING`,
      ]) {
        const r = await app.call(reviewer1, "GET", path);
        assert.equal(r.status, 403, r.text);
        assert.equal(r.cache, "no-store");
        assert.ok(!r.text.includes(SECRET.phone));
      }
      assert.equal(
        await auditCount("private_contact.admin_read", reviewer1),
        0,
      );
    });

    test("the assigned reviewer reads contacts: no-store, audited, and the audit row holds no contact data", async () => {
      const r = await app.call(reviewer1, "GET", contactsPath());
      assert.equal(r.status, 200, r.text);
      assert.equal(r.cache, "no-store");
      assert.equal(r.json["items"][0]["phone"], SECRET.phone);
      assert.equal(
        await auditCount("private_contact.admin_read", reviewer1),
        1,
      );
      const row = await app.h.admin.query(
        "SELECT resource, metadata FROM organization.audit_event WHERE action = 'private_contact.admin_read' AND actor = $1",
        [reviewer1],
      );
      const text = JSON.stringify(row.rows);
      for (const value of [SECRET.phone, SECRET.email, "Private Person"]) {
        assert.ok(!text.includes(value), `audit row holds ${value}`);
      }
    });

    test("signed document URLs: admin and assigned reviewer get them no-store; staff, other tenants and the unassigned do not", async () => {
      const memberPath = `${o}/verification-cases/${b.caseId}/documents/${b.documentId}/access`;
      const reviewPath = `/api/v1/verification-cases/${b.caseId}/documents/${b.documentId}/access`;

      const admin = await app.call(b.admin, "GET", memberPath);
      assert.equal(admin.status, 200, admin.text);
      assert.equal(admin.cache, "no-store");
      assert.match(admin.json["url"], /^https:\/\//);

      const rev = await app.call(reviewer1, "GET", reviewPath);
      assert.equal(rev.status, 200, rev.text);
      assert.equal(rev.cache, "no-store");

      const staff = await app.call(b.staff, "GET", memberPath);
      assert.equal(staff.status, 403, staff.text);
      const other = await app.call(adminA, "GET", memberPath);
      assert.equal(other.status, 404, other.text);
      const nonPlatform = await app.call(adminA, "GET", reviewPath);
      assert.ok([401, 403, 404].includes(nonPlatform.status), nonPlatform.text);
      for (const r of [staff, other, nonPlatform]) {
        assert.ok(!r.text.includes("storage.invalid"), "refusal carries a URL");
      }
      // Disclosure is audited, and the audit row never holds the URL.
      const rows = await app.h.admin.query(
        "SELECT metadata, resource FROM organization.audit_event WHERE actor = ANY($1::text[]) AND action LIKE '%document%'",
        [[b.admin, reviewer1]],
      );
      assert.ok(rows.rows.length >= 2, "document access was not audited");
      assert.ok(!JSON.stringify(rows.rows).includes("storage.invalid"));
    });

    test("a decision ends the reviewer's contact access on the very next request", async () => {
      // The service fails closed with 503 when SERIALIZABLE retries are exhausted; the client retries.
      let approve = await app.call(
        reviewer1,
        "POST",
        `/api/v1/verification-cases/${b.caseId}/approve`,
      );
      for (let i = 0; i < 3 && approve.status === 503; i += 1) {
        approve = await app.call(
          reviewer1,
          "POST",
          `/api/v1/verification-cases/${b.caseId}/approve`,
        );
      }
      assert.equal(approve.status, 200, approve.text);
      const r = await app.call(reviewer1, "GET", contactsPath());
      assert.equal(r.status, 403, r.text);
      assert.equal(r.cache, "no-store");
      assert.ok(!r.text.includes(SECRET.phone));
    });

    test("every storefront grant has a consent record; refused and unauthorized attempts add none", async () => {
      const consent = async (): Promise<Array<Record<string, any>>> =>
        (
          await app.h.admin.query(
            "SELECT user_id, purpose, policy_version, action FROM organization.consent_record WHERE organization_id = $1 AND purpose = $2 ORDER BY occurred_at, id",
            [b.org, PURPOSE],
          )
        ).rows;
      const before = (await consent()).length;
      assert.equal(before, 1, "buildTenantB granted one designation");

      const created = await app.call(
        b.admin,
        "POST",
        `${o}/locations`,
        privateLocation,
      );
      const path = `${o}/locations/${created.json["locationId"]}/storefront-designation`;

      const noConsent = await app.call(b.admin, "PUT", path, {
        consent: false,
      });
      assert.equal(noConsent.status, 422, noConsent.text);
      const missing = await app.call(b.admin, "PUT", path, {});
      assert.ok(missing.status >= 400 && missing.status < 500, missing.text);
      const staff = await app.call(b.staff, "PUT", path, { consent: true });
      assert.equal(staff.status, 403, staff.text);
      const outsider = await app.call(adminA, "PUT", path, { consent: true });
      assert.equal(outsider.status, 404, outsider.text);
      assert.equal(
        (await consent()).length,
        before,
        "a refused request left a consent record",
      );

      const granted = await app.call(b.admin, "PUT", path, { consent: true });
      assert.equal(granted.status, 200, granted.text);
      const afterGrant = await consent();
      assert.equal(afterGrant.length, before + 1);
      const last = afterGrant[afterGrant.length - 1];
      assert.equal(last?.["user_id"], b.admin);
      assert.equal(last?.["policy_version"], "test-consent-v1");
      assert.equal(last?.["action"], "GRANTED");

      // Revocation takes effect at once on the public read and is recorded too.
      const shown = await app.call(b.admin, "GET", `${o}/locations`);
      const id = created.json["locationId"] as string;
      const item = (shown.json["items"] as Array<Record<string, unknown>>).find(
        (i) => i["locationId"] === id,
      );
      assert.equal(item?.["storefrontAddress"], SECRET.address);
      const revoked = await app.call(b.admin, "DELETE", path);
      assert.equal(revoked.status, 200, revoked.text);
      const hidden = await app.call(b.admin, "GET", `${o}/locations`);
      const gone = (
        hidden.json["items"] as Array<Record<string, unknown>>
      ).find((i) => i["locationId"] === id);
      assert.equal(gone?.["storefrontAddress"], null);
      assert.ok(!hidden.text.includes(SECRET.address));
      const afterRevoke = await consent();
      assert.equal(afterRevoke[afterRevoke.length - 1]?.["action"], "REVOKED");
      // Consent rows are append-only: the runtime role cannot rewrite or delete them (SEC-010).
      assert.equal(afterRevoke.length, before + 2);
    });

    test("the exact location read is audited, no-store and carries the address only to an admin", async () => {
      const path = `${o}/locations/${b.privateLocationId}/private`;
      const r = await app.call(b.admin, "GET", path);
      assert.equal(r.status, 200, r.text);
      assert.equal(r.cache, "no-store");
      assert.equal(r.json["exactAddress"], SECRET.address);
      const rows = await app.h.admin.query(
        "SELECT resource, metadata FROM organization.audit_event WHERE actor = $1 AND action LIKE 'location%'",
        [b.admin],
      );
      assert.ok(rows.rows.length >= 1, "exact location read was not audited");
      const text = JSON.stringify(rows.rows);
      assert.ok(!text.includes(SECRET.address) && !text.includes(SECRET.lat));
    });

    test("across this suite no log, audit row, outbox event or error body holds a private value", async () => {
      await app.assertNoLeaks();
      const cap = await app.captured();
      assert.ok(
        cap.logs.length > 0 && cap.audit.length > 0 && cap.outbox.length > 0,
      );
    });
  },
);
