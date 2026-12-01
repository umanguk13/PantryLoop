import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import fc from "fast-check";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";
import {
  allKeys,
  startAcceptanceApp,
  type AcceptanceApp,
  type Json,
} from "./support/acceptance-app.ts";

// PL-003 task 7.6. Property tests over the real app and the local PostGIS container. Few runs per
// property because every run writes to the database.
// Property 1: Validates FR-003 (registration idempotent by key), also FR-001, FR-002, FR-004.
// Property 2: Validates FR-013, PRV-001 (public profile is status-gated).
// Property 17: Validates PRV-001 (private fields never appear outside an authorized read).

const RUNS = 8;
const STATUSES = ["PENDING", "VERIFIED", "REJECTED", "SUSPENDED"] as const;
const PUBLIC_KEYS = [
  "id",
  "organizationType",
  "displayName",
  "publicLabel",
  "description",
];

const word = fc.stringMatching(/^[A-Za-z0-9]{3,20}$/);
const payloadArb = fc.record({
  organizationType: fc.constantFrom("DONOR", "NGO", "DELIVERY_PARTNER"),
  legalName: word,
  displayName: word,
  publicLabel: fc.option(word, { nil: null }),
  description: fc.option(word, { nil: null }),
});

describe("registration and profile properties", { skip: SKIP_REASON }, () => {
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
      for (const id of h.orgIds) {
        await h.admin.query(
          "DELETE FROM organization.private_contact WHERE organization_id = $1",
          [id],
        );
      }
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
      await h.admin.query(
        "DELETE FROM organization.membership WHERE user_id = ANY($1::text[])",
        [users],
      );
    }
    await h?.close();
  });

  async function register(
    user: string,
    key: string,
    body: unknown,
  ): Promise<{ status: number; json: Json }> {
    const token = await app.provider.issueToken({ sub: user });
    const response = await fetch(`${app.base}/api/v1/organizations`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      json: (await response.json()) as Json,
    };
  }

  const count = async (sql: string, values: unknown[]): Promise<number> =>
    (await h.admin.query(sql, values)).rows[0]?.["n"] as number;

  test("Property 1: registration is idempotent by key", async () => {
    await fc.assert(
      fc.asyncProperty(
        payloadArb,
        fc.integer({ min: 2, max: 4 }),
        word,
        async (payload, repeats, otherName) => {
          const user = newUser();
          const key = `k-${randomUUID()}`;
          const first = await register(user, key, payload);
          assert.equal(first.status, 201);
          const orgId = first.json["id"] as string;
          h.orgIds.push(orgId);
          for (let i = 1; i < repeats; i++) {
            const again = await register(user, key, payload);
            assert.equal(again.status, 201);
            assert.deepEqual(again.json, first.json);
          }
          const state = async () => ({
            orgs: await count(
              `SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1`,
              [user],
            ),
            audit: await count(
              `SELECT count(*)::int AS n FROM organization.audit_event
                 WHERE actor = $1 AND action = 'organization.register'`,
              [user],
            ),
            events: await count(
              `SELECT count(*)::int AS n FROM organization.outbox
                 WHERE payload->>'eventType' = 'OrganizationRegistered'
                   AND payload->'payload'->>'registeredByUserId' = $1`,
              [user],
            ),
          });
          assert.deepEqual(await state(), { orgs: 1, audit: 1, events: 1 });

          const different = await register(user, key, {
            ...payload,
            displayName: `${payload.displayName}${otherName}`,
          });
          assert.equal(different.status, 422);
          assert.equal(
            (different.json["error"] as { code?: string }).code,
            "IDEMPOTENCY_KEY_REUSED",
          );
          assert.deepEqual(await state(), { orgs: 1, audit: 1, events: 1 });
        },
      ),
      { numRuns: RUNS },
    );
  });

  test("Property 2: public profile visibility is status-gated", async () => {
    await fc.assert(
      fc.asyncProperty(
        payloadArb,
        fc.constantFrom(...STATUSES),
        async (payload, status) => {
          const owner = newUser();
          const viewer = newUser();
          const created = await register(owner, `k-${randomUUID()}`, payload);
          const id = created.json["id"] as string;
          h.orgIds.push(id);
          await h.admin.query(
            "UPDATE organization.organization SET status = $2, status_before_suspension = $3 WHERE id = $1",
            [id, status, status === "SUSPENDED" ? "VERIFIED" : null],
          );
          const r = await app.call(
            viewer,
            "GET",
            `/api/v1/organizations/${id}/public-profile`,
          );
          if (status === "VERIFIED") {
            assert.equal(r.status, 200);
            assert.deepEqual(
              [...allKeys(r.json)].sort(),
              [...PUBLIC_KEYS].sort(),
            );
            assert.equal(r.json["displayName"], payload.displayName);
            assert.ok(
              !JSON.stringify(r.json).includes(payload.legalName) ||
                payload.legalName === payload.displayName,
            );
          } else {
            assert.equal(r.status, 404);
            assert.ok(
              !JSON.stringify(r.json).includes(payload.displayName) ||
                payload.displayName.length < 4,
            );
          }
        },
      ),
      { numRuns: RUNS },
    );
  });

  test("Property 17: private fields never appear outside an authorized read", async () => {
    const privateArb = fc.record({
      legal: fc.stringMatching(/^[a-z]{8,14}$/),
      contact: fc.stringMatching(/^[a-z]{8,14}$/),
      local: fc.stringMatching(/^[a-z]{8,14}$/),
      phone: fc.stringMatching(/^[1-9][0-9]{9,11}$/),
      street: fc.stringMatching(/^[a-z]{8,14}$/),
    });
    await fc.assert(
      fc.asyncProperty(privateArb, async (p) => {
        const admin = newUser();
        const staff = newUser();
        const outsider = newUser();
        const marker = randomUUID().slice(0, 8);
        const secrets = {
          legal: `Legal${p.legal}${marker}`,
          contact: `Person${p.contact}${marker}`,
          email: `${p.local}${marker}@example.org`,
          phone: `+${p.phone}`,
          street: `Street${p.street}${marker}`,
        };
        const created = await register(admin, `k-${randomUUID()}`, {
          organizationType: "DONOR",
          legalName: secrets.legal,
          displayName: `Display${marker}`,
        });
        assert.equal(created.status, 201);
        const org = created.json["id"] as string;
        h.orgIds.push(org);
        await h.uow.run(({ repositories }) =>
          repositories.memberships.add(
            h.scopeFor(org, admin),
            staff,
            "DONOR_STAFF",
          ),
        );
        await h.admin.query(
          "UPDATE organization.organization SET status = 'VERIFIED' WHERE id = $1",
          [org],
        );
        const contact = await app.call(
          admin,
          "POST",
          `/api/v1/organizations/${org}/contacts`,
          {
            name: secrets.contact,
            email: secrets.email,
            phone: secrets.phone,
          },
        );
        assert.equal(contact.status, 201);

        // Authorized private reads exist and do return the values.
        const adminRead = await app.call(
          admin,
          "GET",
          `/api/v1/organizations/${org}`,
        );
        assert.equal(adminRead.json["legalName"], secrets.legal);

        // Every non-authorized read must be free of the values and of private key names.
        const unauthorized: Json[] = [
          (
            await app.call(
              outsider,
              "GET",
              `/api/v1/organizations/${org}/public-profile`,
            )
          ).json,
          (await app.call(staff, "GET", `/api/v1/organizations/${org}`)).json,
          (await app.call(staff, "GET", `/api/v1/organizations`)).json,
          (
            await app.call(
              staff,
              "GET",
              `/api/v1/organizations/${org}/contacts`,
            )
          ).json,
          (
            await app.call(
              outsider,
              "GET",
              `/api/v1/organizations/${org}/contacts`,
            )
          ).json,
          (
            await app.call(
              staff,
              "GET",
              `/api/v1/organizations/${org}/locations`,
            )
          ).json,
        ];
        const stored = await Promise.all([
          h.admin.query(
            "SELECT metadata, resource FROM organization.audit_event WHERE actor = $1",
            [admin],
          ),
          h.admin.query(
            "SELECT payload FROM organization.outbox WHERE payload->'payload'->>'actor' = $1 OR payload->>'aggregateId' = $2",
            [admin, org],
          ),
        ]);
        const leakTargets: unknown[] = [
          ...unauthorized,
          stored[0].rows,
          stored[1].rows,
        ];
        for (const target of leakTargets) {
          const text = JSON.stringify(target);
          for (const [name, value] of Object.entries(secrets)) {
            assert.ok(!text.includes(value), `${name} leaked`);
          }
          const keys = allKeys(target);
          for (const k of ["legalName", "email", "phone", "exactAddress"]) {
            if (target === stored[0].rows || target === stored[1].rows)
              continue;
            assert.ok(!keys.has(k), `key ${k} present in an unauthorized read`);
          }
        }
        for (const row of stored[1].rows) {
          assert.deepEqual(findPrivateData(row["payload"]), []);
        }
        for (const row of stored[0].rows) {
          assert.deepEqual(findPrivateData(row["metadata"] ?? {}), []);
        }
      }),
      { numRuns: RUNS },
    );
  });
});
