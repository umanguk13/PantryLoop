import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  InMemoryServiceIdentityVerifier,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { parsePurposeRef } from "../src/modules/organization/application/private-location-read.ts";
import { createPrivateLocationRead } from "../src/modules/organization/application/private-location-read.ts";
import { createReadModels } from "../src/modules/organization/application/read-models.ts";
import { ORGANIZATION_SERVICE_AUDIENCE } from "../src/modules/organization/presentation/middleware/internal-auth.middleware.ts";
import { createInternalRouter } from "../src/modules/organization/presentation/routes/internal.router.ts";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";

// PL-003 task 13.2. Owner-side private-location read (FR-120, PRV-002, ADR-0002 section 4).

const NOW = 8_000_000;
const SCOPE = "location:read-private";
const ADDRESS = "42 Private Lane, Ahmedabad 380015";
const PURPOSE = "grant-1f2e3d4c";

describe("parsePurposeRef", () => {
  test("accepts opaque references and rejects empty, short, spaced or address-like values", () => {
    for (const ok of [PURPOSE, randomUUID(), "task:2026.12-abc_def"]) {
      assert.equal(parsePurposeRef(ok), ok);
    }
    for (const bad of [
      undefined,
      "",
      "short",
      "has space in it",
      "42 Private Lane",
      "a@b.example.com",
      "x".repeat(129),
      "-leading-dash",
      ["a", "b"],
    ]) {
      assert.throws(() => parsePurposeRef(bad), /not valid/, String(bad));
    }
  });
});

describe("private-location internal route", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let server: Server;
  let base = "";
  const caller = `it-${randomUUID()}`;
  const admin = randomUUID();
  let orgA = "";
  let orgB = "";
  let locA = "";
  let locB = "";

  before(async () => {
    h = await createHarness();
    const verifier = new InMemoryServiceIdentityVerifier(() => NOW);
    const issue = (token: string, audience: string, scopes: string[]) =>
      verifier.issue(token, {
        caller,
        audience,
        scopes,
        expiresAt: NOW + 60_000,
      });
    issue("ok", ORGANIZATION_SERVICE_AUDIENCE, [SCOPE]);
    issue("wrong-scope", ORGANIZATION_SERVICE_AUDIENCE, [
      "organization:read-snapshot",
    ]);
    issue("wrong-aud", "inventory-service", [SCOPE]);

    orgA = await h.newOrganization(admin, "NGO");
    orgB = await h.newOrganization(randomUUID(), "NGO");
    const create = (org: string, address: string) =>
      h.uow.run(({ repositories }) =>
        repositories.locations.create(h.scopeFor(org, admin), {
          exactAddress: address,
          exactLat: 23.0225,
          exactLng: 72.5714,
          approxLat: 23.02,
          approxLng: 72.57,
          publicLabel: "Public label",
        }),
      );
    locA = await create(orgA, ADDRESS);
    locB = await create(orgB, "7 Other Road, Surat");

    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createInternalRouter({
        verifier,
        readModels: createReadModels({ uow: h.uow }),
        privateLocation: createPrivateLocationRead({ uow: h.uow }),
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
      await h.admin.query(
        "DELETE FROM organization.audit_event WHERE actor = $1",
        [caller],
      );
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = $1",
        [caller],
      );
      for (const table of ["location_public", "location_private", "location"]) {
        await h.admin.query(
          `DELETE FROM organization.${table} WHERE organization_id = ANY($1::uuid[])`,
          [[orgA, orgB]],
        );
      }
      await h.admin.query(
        "DELETE FROM organization.account_status WHERE user_id = $1",
        [admin],
      );
      await h.close();
    }
  });

  async function get(path: string, token?: string) {
    const response = await fetch(`${base}${path}`, {
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    });
    return {
      status: response.status,
      cacheControl: response.headers.get("cache-control"),
      text: await response.text(),
    };
  }

  const url = (org: string, loc: string, purpose = PURPOSE): string =>
    `/internal/v1/organizations/${org}/private-location?locationId=${loc}&purposeRef=${purpose}`;

  const audit = async (outcome: string) =>
    (
      await h.admin.query(
        "SELECT action, resource, outcome, metadata FROM organization.audit_event WHERE actor = $1 AND action = 'location.private_read' AND outcome = $2",
        [caller, outcome],
      )
    ).rows as Array<{
      action: string;
      resource: string;
      outcome: string;
      metadata: Record<string, unknown>;
    }>;

  test("returns only the private location fields, no-store", async () => {
    const r = await get(url(orgA, locA), "ok");
    assert.equal(r.status, 200, r.text);
    assert.equal(r.cacheControl, "no-store");
    assert.deepEqual(JSON.parse(r.text), {
      locationId: locA,
      exactAddress: ADDRESS,
      exactLat: 23.0225,
      exactLng: 72.5714,
    });
    assert.ok(!r.text.includes("approx"));
    assert.ok(!r.text.includes("Public label"));
  });

  test("a successful read writes an audit row with ids and purpose only, never address or coordinates", async () => {
    const rows = await audit("SUCCESS");
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row?.resource, `location:${locA}`);
    assert.deepEqual(row?.metadata, {
      organizationId: orgA,
      locationId: locA,
      purposeRef: PURPOSE,
      callerService: caller,
    });
    const text = JSON.stringify(row).toLowerCase();
    for (const secret of ["private lane", "ahmedabad", "23.0225", "72.5714"]) {
      assert.ok(!text.includes(secret), secret);
    }
  });

  test("missing, user-only, wrong-audience and wrong-scope tokens are rejected with no data", async () => {
    const cases: Array<[number, string | undefined]> = [
      [401, undefined],
      [401, "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1In0.sig"],
      [403, "wrong-aud"],
      [403, "wrong-scope"],
    ];
    for (const [status, token] of cases) {
      const r = await get(url(orgA, locA), token);
      assert.equal(r.status, status);
      assert.ok(!r.text.includes("Private Lane"));
    }
    assert.equal(
      (await audit("SUCCESS")).length,
      1,
      "rejections write no read row",
    );
  });

  test("a bad or missing purposeRef or locationId is rejected with 400 and nothing is read", async () => {
    for (const path of [
      `/internal/v1/organizations/${orgA}/private-location?locationId=${locA}`,
      url(orgA, locA, "short"),
      url(orgA, locA, "has%20spaces%20in%20it"),
      `/internal/v1/organizations/${orgA}/private-location?purposeRef=${PURPOSE}`,
      url(orgA, "not-a-uuid"),
      url("not-a-uuid", locA),
    ]) {
      const r = await get(path, "ok");
      assert.equal(r.status, 400, path);
      assert.ok(!r.text.includes("Private Lane"));
    }
    assert.equal((await audit("SUCCESS")).length, 1);
  });

  test("a location of another organization and an unknown location are 404 with a DENIED audit row", async () => {
    const before = (await audit("DENIED")).length;
    for (const path of [
      url(orgA, locB),
      url(orgB, locA),
      url(orgA, randomUUID()),
    ]) {
      const r = await get(path, "ok");
      assert.equal(r.status, 404, path);
      assert.ok(!r.text.includes("Other Road"));
      assert.ok(!r.text.includes("Private Lane"));
    }
    const denied = await audit("DENIED");
    assert.equal(denied.length - before, 3);
    assert.equal(JSON.stringify(denied).includes("Road"), false);
  });

  test("the route is not mounted when no reader is wired", async () => {
    const app = express();
    app.use(
      createInternalRouter({
        verifier: new InMemoryServiceIdentityVerifier(() => NOW),
        readModels: createReadModels({ uow: h.uow }),
      }),
    );
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    const s = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => s.once("listening", resolve));
    try {
      const port = (s.address() as AddressInfo).port;
      const res = await fetch(`http://127.0.0.1:${port}${url(orgA, locA)}`, {
        headers: { authorization: "Bearer ok" },
      });
      assert.equal(res.status, 401);
    } finally {
      s.close();
    }
  });
});
