import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createLogger } from "@pantryloop/backend-common";
import { parse } from "yaml";
// eslint-disable-next-line @nx/enforce-module-boundaries -- contract test deliberately reads PL-002 gateway sources (no lib export exists)
import {
  HttpOrganizationServiceClient,
  StubOrganizationServiceClient,
} from "../../../../api-gateway/src/clients/organization-service-client.ts";
import { SKIP_REASON } from "../integration/db.ts";
import {
  SERVICE_TOKEN,
  startContractApp,
  type ContractApp,
} from "../support/contract-app.ts";
import {
  DOCUMENT_UPLOAD_BODY_LIMIT,
  PL003_ROUTE_ENTRIES,
  REQUIRED_SENSITIVE_PATTERNS,
} from "./gateway-route-policy.fixture.ts";

// PL-003 task 14.4 (AC-037 service side, OD-17, OD-18).
//  1. The Gateway route-policy fixture covers every public route of openapi.yaml and no internal
//     or operational route, with the OD-18 upload override and the required `sensitive` entries.
//  2. The real membership-snapshot response (composed app, local database) is accepted by the PL-002
//     HttpOrganizationServiceClient (which parses with the Gateway's own schema) and has exactly the
//     shape the PL-002 StubOrganizationServiceClient serves. Nothing in apps/api-gateway is edited.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const doc = parse(readFileSync(resolve(root, "openapi.yaml"), "utf8")) as {
  paths: Record<string, Record<string, unknown>>;
};
const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const norm = (path: string): string => path.replace(/\{[^}]+\}/g, "{}");

const documented = new Set<string>();
for (const [path, item] of Object.entries(doc.paths)) {
  for (const method of METHODS) {
    if (item[method] !== undefined) {
      documented.add(`${method.toUpperCase()} ${norm(path)}`);
    }
  }
}
const OPERATIONAL = new Set(["/health", "/ready", "/metrics"]);
const publicRoutes = [...documented].filter((key) => {
  const path = key.slice(key.indexOf(" ") + 1);
  return !OPERATIONAL.has(path) && !path.startsWith("/internal/");
});
const fixtureRoutes = PL003_ROUTE_ENTRIES.flatMap((entry) =>
  (entry.methods === "ALL" ? [] : entry.methods).map(
    (method) => `${method} ${norm(entry.pattern)}`,
  ),
);

describe("Gateway route-policy fixture (AC-037, OD-18)", () => {
  test("covers every public route of openapi.yaml, exactly once, and nothing else", () => {
    assert.ok(publicRoutes.length > 0);
    assert.deepEqual([...fixtureRoutes].sort(), [...publicRoutes].sort());
    assert.equal(new Set(fixtureRoutes).size, fixtureRoutes.length);
  });

  test("contains no internal or operational route", () => {
    for (const entry of PL003_ROUTE_ENTRIES) {
      assert.ok(entry.pattern.startsWith("/api/v1/"), entry.pattern);
      assert.ok(!entry.pattern.includes("/internal/"), entry.pattern);
      assert.equal(entry.owner, "organization-service");
      assert.notEqual(entry.methods, "ALL");
    }
  });

  test("every entry is authenticated: no PUBLIC route", () => {
    for (const entry of PL003_ROUTE_ENTRIES) {
      assert.notEqual(entry.access.kind, "PUBLIC", entry.pattern);
    }
  });

  test("the `sensitive` entries are exactly the OD-18 and SEC-011 set", () => {
    const sensitive = new Set(
      PL003_ROUTE_ENTRIES.filter((e) => e.rateClass === "sensitive").map(
        (e) => e.pattern,
      ),
    );
    assert.deepEqual(
      [...sensitive].sort(),
      [...REQUIRED_SENSITIVE_PATTERNS].sort(),
    );
  });

  test("document upload carries the upload-document body override, with the limit tied to the policy reference", () => {
    const uploads = PL003_ROUTE_ENTRIES.filter(
      (e) => e.bodyClass === "upload-document",
    );
    assert.equal(uploads.length, 1);
    assert.deepEqual(uploads[0]?.methods, ["POST"]);
    assert.ok(
      uploads[0]?.pattern.endsWith("/verification-cases/{caseId}/documents"),
    );
    assert.equal(uploads[0]?.timeoutClass, "upload");
    assert.equal(
      PL003_ROUTE_ENTRIES.filter((e) => e.timeoutClass === "upload").length,
      1,
    );
    // No number is invented: the value stays a parameter until the Product Owner sets OD-01.
    assert.equal(
      DOCUMENT_UPLOAD_BODY_LIMIT.policyRef,
      "ORG_VERIFICATION_MAX_DOCUMENT_BYTES",
    );
    assert.equal(DOCUMENT_UPLOAD_BODY_LIMIT.valueBytes, null);
  });
});

describe(
  "membership-snapshot vs PL-002 StubOrganizationServiceClient",
  { skip: SKIP_REASON },
  () => {
    let c: ContractApp;
    const member = randomUUID();
    const disabled = randomUUID();
    const unknown = randomUUID();
    let org = "";

    before(async () => {
      c = await startContractApp();
      c.actors.push(member, disabled, unknown);
      org = await c.h.newOrganization(member, "NGO");
      const reply = await c.call({
        as: c.platformAdmin,
        method: "POST",
        path: `/api/v1/organizations/accounts/${disabled}/disable`,
        body: { reason: "Gateway compatibility test" },
      });
      assert.ok([200, 204].includes(reply.status), reply.text);
    });

    after(async () => {
      await c?.close();
    });

    async function real(userId: string): Promise<Record<string, unknown>> {
      const reply = await c.call({
        service: true,
        method: "GET",
        path: `/internal/v1/users/${userId}/membership-snapshot`,
      });
      assert.equal(reply.status, 200, reply.text);
      return reply.json;
    }

    const stubShape = async (
      snapshot: Awaited<
        ReturnType<StubOrganizationServiceClient["getMembershipSnapshot"]>
      >,
    ) => {
      const stub = new StubOrganizationServiceClient().setSnapshot(
        "u",
        snapshot,
      );
      return stub.getMembershipSnapshot("u");
    };

    test("a member snapshot is accepted by the PL-002 HTTP client and has the stub's exact keys", async () => {
      const client = new HttpOrganizationServiceClient({
        baseUrl: c.base,
        timeoutMs: 5000,
        logger: createLogger({ service: "gateway-compat", level: "silent" }),
        serviceToken: () => Promise.resolve(SERVICE_TOKEN),
      });
      const parsed = await client.getMembershipSnapshot(member);
      const body = await real(member);
      // The gateway schema strips unknown keys, so compare key sets on the raw body.
      const reference = await stubShape(parsed);
      assert.deepEqual(Object.keys(body).sort(), Object.keys(reference).sort());
      assert.equal(parsed.accountStatus, "ACTIVE");
      assert.deepEqual(parsed.platformRoles, []);
      assert.equal(parsed.memberships.length, 1);
      const [first] = parsed.memberships;
      const [rawFirst] = body["memberships"] as Record<string, unknown>[];
      assert.equal(first?.organizationId, org);
      assert.equal(first?.organizationType, "NGO");
      assert.equal(first?.role, "NGO_ADMIN");
      assert.deepEqual(
        Object.keys(rawFirst ?? {}).sort(),
        Object.keys(first ?? {}).sort(),
      );
      assert.deepEqual(body, JSON.parse(JSON.stringify(parsed)));
    });

    test("disabled, platform-admin and unknown users are accepted with the same shape", async () => {
      const client = new HttpOrganizationServiceClient({
        baseUrl: c.base,
        timeoutMs: 5000,
        logger: createLogger({ service: "gateway-compat", level: "silent" }),
        serviceToken: () => Promise.resolve(SERVICE_TOKEN),
      });
      const off = await client.getMembershipSnapshot(disabled);
      assert.equal(off.accountStatus, "DISABLED");
      assert.deepEqual(off.memberships, []);
      const admin = await client.getMembershipSnapshot(c.platformAdmin);
      assert.deepEqual(admin.platformRoles, ["PLATFORM_ADMIN"]);
      assert.deepEqual(admin.memberships, []);
      const none = await client.getMembershipSnapshot(unknown);
      assert.equal(none.accountStatus, "ACTIVE");
      for (const [id, parsed] of [
        [disabled, off],
        [c.platformAdmin, admin],
        [unknown, none],
      ] as const) {
        assert.deepEqual(await real(id), JSON.parse(JSON.stringify(parsed)));
      }
    });
  },
);
