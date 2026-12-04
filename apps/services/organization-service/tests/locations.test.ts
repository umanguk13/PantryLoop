import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";
import {
  allKeys,
  startAcceptanceApp,
  type AcceptanceApp,
  type Json,
} from "./support/acceptance-app.ts";

// PL-003 task 7.5, locations. AC-027, AC-028, FR-020 to FR-027, PRV-003. Consolidated suite on top of
// the 7.4 tests: no response shape of any route carries both public and private location fields.
// OD-10 and OD-11 are unset in the product; the values below are TEST-ONLY configuration.

const PURPOSE = "STOREFRONT_ADDRESS_PUBLIC_DESIGNATION";
const PUBLIC_FIELDS = ["approxLat", "approxLng", "storefrontAddress"];
const PRIVATE_FIELDS = ["exactAddress", "exactLat", "exactLng"];

describe("locations (consolidated)", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let app: AcceptanceApp;
  const admin = randomUUID();
  const staff = randomUUID();
  const outsider = randomUUID();
  let org = "";
  const body = {
    exactAddress: "Hiddenweg 12, 10115 Berlin",
    exactLat: 52.520008,
    exactLng: 13.404954,
    publicLabel: "Main site",
  };

  before(async () => {
    h = await createHarness();
    app = await startAcceptanceApp(h);
    app.setPolicy({
      publicCoordinatePrecisionMeters: 500,
      consentPolicyVersions: { [PURPOSE]: "test-consent-v1" },
    });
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
          `DELETE FROM organization.storefront_designation WHERE location_id IN
             (SELECT id FROM organization.location WHERE organization_id = $1)`,
          [id],
        );
        for (const table of [
          "location_public",
          "location_private",
          "location",
          "consent_record",
        ]) {
          await h.admin.query(
            `DELETE FROM organization.${table} WHERE organization_id = $1`,
            [id],
          );
        }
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

  const locs = `/api/v1/organizations`;

  function assertNotBoth(label: string, json: unknown): void {
    const keys = allKeys(json);
    const pub = PUBLIC_FIELDS.filter((k) => keys.has(k));
    const priv = PRIVATE_FIELDS.filter((k) => keys.has(k));
    assert.ok(
      pub.length === 0 || priv.length === 0,
      `${label} carries public ${pub.join(",")} and private ${priv.join(",")}`,
    );
  }

  test("AC-027: create returns identifiers only; public read has approximate data and no exact data", async () => {
    const created = await app.call(
      admin,
      "POST",
      `${locs}/${org}/locations`,
      body,
    );
    assert.equal(created.status, 201);
    assert.deepEqual(Object.keys(created.json), ["locationId"]);

    const list = await app.call(staff, "GET", `${locs}/${org}/locations`);
    assert.equal(list.status, 200);
    const text = JSON.stringify(list.json);
    assert.ok(!text.includes("Hiddenweg"));
    assert.ok(!text.includes("52.520008"));
    assert.ok(!text.includes("13.404954"));
    const item = (list.json["items"] as Json[])[0] as Json;
    assert.ok(typeof item["approxLat"] === "number");
    assert.notEqual(item["approxLat"], body.exactLat);
  });

  test("AC-027: the exact location is returned only to an Admin_Role member, uncached", async () => {
    const id = (await app.call(admin, "POST", `${locs}/${org}/locations`, body))
      .json["locationId"] as string;
    const path = `${locs}/${org}/locations/${id}/private`;
    assert.equal((await app.call(staff, "GET", path)).status, 403);
    assert.equal((await app.call(outsider, "GET", path)).status, 404);
    const ok = await app.call(admin, "GET", path);
    assert.equal(ok.status, 200);
    assert.equal(ok.cache, "no-store");
    assert.equal(ok.json["exactAddress"], body.exactAddress);
  });

  test("FR-022: without a configured precision nothing is stored and the error is POLICY_NOT_CONFIGURED", async () => {
    app.setPolicy({});
    const r = await app.call(admin, "POST", `${locs}/${org}/locations`, body);
    assert.equal(r.status, 503);
    assert.equal(
      (r.json["error"] as { code: string }).code,
      "POLICY_NOT_CONFIGURED",
    );
    app.setPolicy({
      publicCoordinatePrecisionMeters: 500,
      consentPolicyVersions: { [PURPOSE]: "test-consent-v1" },
    });
  });

  test("AC-028: designation needs explicit consent and stores a consent record; revoke clears the public address", async () => {
    const id = (await app.call(admin, "POST", `${locs}/${org}/locations`, body))
      .json["locationId"] as string;
    const path = `${locs}/${org}/locations/${id}/storefront-designation`;
    const noConsent = await app.call(admin, "PUT", path, { consent: false });
    assert.equal(noConsent.status, 422);
    assert.equal(
      (noConsent.json["error"] as { code: string }).code,
      "CONSENT_REQUIRED",
    );

    const granted = await app.call(admin, "PUT", path, { consent: true });
    assert.equal(granted.status, 200);
    const record = await h.admin.query(
      "SELECT user_id, policy_version, action FROM organization.consent_record WHERE organization_id = $1 AND purpose = $2 ORDER BY occurred_at DESC LIMIT 1",
      [org, PURPOSE],
    );
    assert.equal(record.rows[0]?.["user_id"], admin);
    assert.equal(record.rows[0]?.["policy_version"], "test-consent-v1");
    assert.equal(record.rows[0]?.["action"], "GRANTED");

    const shown = (
      (await app.call(staff, "GET", `${locs}/${org}/locations`)).json[
        "items"
      ] as Json[]
    ).find((i) => i["locationId"] === id);
    assert.equal(shown?.["storefrontAddress"], body.exactAddress);

    assert.equal((await app.call(admin, "DELETE", path)).status, 200);
    const hidden = (
      (await app.call(staff, "GET", `${locs}/${org}/locations`)).json[
        "items"
      ] as Json[]
    ).find((i) => i["locationId"] === id);
    assert.equal(hidden?.["storefrontAddress"], null);
  });

  test("no response shape contains both public and private location fields", async () => {
    const id = (await app.call(admin, "POST", `${locs}/${org}/locations`, body))
      .json["locationId"] as string;
    await app.call(
      admin,
      "PUT",
      `${locs}/${org}/locations/${id}/storefront-designation`,
      { consent: true },
    );

    const responses: [string, Json][] = [];
    const record = async (
      label: string,
      user: string,
      method: string,
      path: string,
      payload?: unknown,
    ): Promise<void> => {
      const r = await app.call(user, method, path, payload);
      assert.ok(r.status < 500, `${label} -> ${r.status}`);
      responses.push([label, r.json]);
    };

    await record("create", admin, "POST", `${locs}/${org}/locations`, body);
    await record("update", admin, "PUT", `${locs}/${org}/locations/${id}`, {
      ...body,
      exactAddress: body.exactAddress,
    });
    await record("public list", staff, "GET", `${locs}/${org}/locations`);
    await record("admin public list", admin, "GET", `${locs}/${org}/locations`);
    await record(
      "private read",
      admin,
      "GET",
      `${locs}/${org}/locations/${id}/private`,
    );
    await record(
      "designate",
      admin,
      "PUT",
      `${locs}/${org}/locations/${id}/storefront-designation`,
      { consent: true },
    );
    await record(
      "revoke",
      admin,
      "DELETE",
      `${locs}/${org}/locations/${id}/storefront-designation`,
    );
    await record("organization read (admin)", admin, "GET", `${locs}/${org}`);
    await record("organization read (staff)", staff, "GET", `${locs}/${org}`);
    await record("organization list", admin, "GET", `${locs}`);
    await record(
      "public profile",
      outsider,
      "GET",
      `${locs}/${org}/public-profile`,
    );
    await record(
      "denied private read",
      staff,
      "GET",
      `${locs}/${org}/locations/${id}/private`,
    );
    await record(
      "cross-tenant read",
      outsider,
      "GET",
      `${locs}/${org}/locations`,
    );

    for (const [label, json] of responses) assertNotBoth(label, json);
    // Sanity: the check can fail. Both families do appear in some responses, never together.
    const some = (fields: string[]) =>
      responses.some(([, j]) => fields.some((f) => allKeys(j).has(f)));
    assert.ok(some(PUBLIC_FIELDS));
    assert.ok(some(PRIVATE_FIELDS));
    assert.throws(() =>
      assertNotBoth("synthetic", { approxLat: 1, exactLat: 2 }),
    );
  });
});
