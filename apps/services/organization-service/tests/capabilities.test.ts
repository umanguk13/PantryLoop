import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { createManageCapabilities } from "../src/modules/organization/application/manage-capabilities.ts";
import { createTenantScope } from "../src/modules/organization/domain/tenant-scope.ts";
import { createWellFormedCapabilityCatalog } from "../src/modules/organization/infrastructure/policy/capability-catalog.ts";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";

// PL-003 task 8.3, capabilities (FR-034 to FR-037). Consolidates the gaps left by
// manage-capabilities.test.ts and integration/capabilities.test.ts: type restriction, stale
// version, prior versions kept, event content, and a real-PostgreSQL run that drives the use case
// directly (the HTTP path is covered by the integration file).

const ORG = "11111111-1111-4111-8111-111111111111";
const catalog = createWellFormedCapabilityCatalog();
const scopeOf = (org = ORG) =>
  createTenantScope({
    organizationId: org,
    callerUserId: "user-1",
    callerRole: "NGO_ADMIN",
  });

function fake(type: "DONOR" | "NGO" | "DELIVERY_PARTNER" = "NGO") {
  const versions: Array<{
    version: number;
    codes: string[];
    id: string;
    organizationId: string;
    createdAt: Date;
  }> = [];
  const outbox: Array<Record<string, any>> = [];
  const audit: Array<Record<string, any>> = [];
  let aggregate = 3;
  const repositories = {
    organizations: {
      findById: () =>
        Promise.resolve({
          id: ORG,
          organizationType: type,
          aggregateVersion: aggregate,
        }),
      updatePublicProfile: (_s: unknown, expected: number) => {
        if (expected !== aggregate) return Promise.resolve(false);
        aggregate += 1;
        return Promise.resolve(true);
      },
    },
    capabilities: {
      getLatest: () => Promise.resolve(versions.at(-1) ?? null),
      listVersions: () => Promise.resolve([...versions]),
      appendVersion: (_s: unknown, codes: readonly string[]) => {
        const record = {
          version: versions.length + 1,
          codes: [...codes],
          id: `v${versions.length + 1}`,
          organizationId: ORG,
          createdAt: new Date(),
        };
        versions.push(record);
        return Promise.resolve(record);
      },
    },
  };
  const uow = {
    run: (work: (context: unknown) => Promise<unknown>) =>
      work({
        repositories,
        audit: {
          record: (r: Record<string, any>) =>
            Promise.resolve(void audit.push(r)),
        },
        outbox: {
          add: (e: Record<string, any>) => Promise.resolve(void outbox.push(e)),
        },
      }),
  };
  const service = createManageCapabilities({
    uow: uow as never,
    catalog,
    now: () => new Date("2030-01-02T03:04:05.000Z"),
  });
  return { service, versions, outbox, audit, aggregate: () => aggregate };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof AppError, String(error));
    return error.code;
  }
  assert.fail("expected the call to be rejected");
}

describe("capabilities: type restriction (FR-035)", () => {
  test("DONOR and DELIVERY_PARTNER cannot replace or read capabilities and nothing is written", async () => {
    for (const type of ["DONOR", "DELIVERY_PARTNER"] as const) {
      const f = fake(type);
      const scope = scopeOf();
      const input = {
        scope,
        codes: ["A"],
        expectedVersion: 0,
        correlationId: "c",
      };
      assert.equal(
        await codeOf(f.service.replace(input)),
        "ORGANIZATION_TYPE_NOT_ALLOWED",
        type,
      );
      assert.equal(
        await codeOf(f.service.getCurrent(scope)),
        "ORGANIZATION_TYPE_NOT_ALLOWED",
        type,
      );
      assert.equal(
        await codeOf(f.service.listVersions(scope)),
        "ORGANIZATION_TYPE_NOT_ALLOWED",
        type,
      );
      assert.equal(f.versions.length, 0);
      assert.equal(f.outbox.length, 0);
      assert.equal(f.audit.length, 0);
      assert.equal(f.aggregate(), 3);
    }
  });
});

describe("capabilities: stale version (FR-034)", () => {
  test("only expectedVersion equal to the latest version is accepted; others are VERSION_CONFLICT", async () => {
    const f = fake();
    const scope = scopeOf();
    await f.service.replace({
      scope,
      codes: ["A"],
      expectedVersion: 0,
      correlationId: "c",
    });
    await f.service.replace({
      scope,
      codes: ["B"],
      expectedVersion: 1,
      correlationId: "c",
    });
    for (const expectedVersion of [0, 1, 3, 99]) {
      assert.equal(
        await codeOf(
          f.service.replace({
            scope,
            codes: ["C"],
            expectedVersion,
            correlationId: "c",
          }),
        ),
        "VERSION_CONFLICT",
        String(expectedVersion),
      );
    }
    assert.equal(f.versions.length, 2);
    assert.equal(f.outbox.length, 2);
    assert.equal(f.aggregate(), 5);
  });

  test("a replay of the same request after success is a conflict, not a second version", async () => {
    const f = fake();
    const input = {
      scope: scopeOf(),
      codes: ["A"],
      expectedVersion: 0,
      correlationId: "c",
    };
    await f.service.replace(input);
    assert.equal(await codeOf(f.service.replace(input)), "VERSION_CONFLICT");
    assert.equal(f.versions.length, 1);
  });

  test("a lost aggregate version bump is VERSION_CONFLICT", async () => {
    const f = fake();
    // Reads see aggregate version 3 but the bump expects it to still be 3; force a mismatch.
    const racing = createManageCapabilities({
      uow: {
        run: (work: (c: unknown) => Promise<unknown>) =>
          work({
            repositories: {
              organizations: {
                findById: () =>
                  Promise.resolve({
                    id: ORG,
                    organizationType: "NGO",
                    aggregateVersion: 3,
                  }),
                updatePublicProfile: () => Promise.resolve(false),
              },
              capabilities: {
                getLatest: () => Promise.resolve(null),
                appendVersion: () =>
                  Promise.reject(new Error("must not write")),
              },
            },
            audit: {
              record: () => Promise.reject(new Error("must not audit")),
            },
            outbox: { add: () => Promise.reject(new Error("must not emit")) },
          }),
      } as never,
      catalog,
    });
    assert.equal(
      await codeOf(
        racing.replace({
          scope: scopeOf(),
          codes: ["A"],
          expectedVersion: 0,
          correlationId: "c",
        }),
      ),
      "VERSION_CONFLICT",
    );
    assert.equal(f.versions.length, 0);
  });
});

describe("capabilities: prior versions kept (FR-037)", () => {
  test("each replace appends an immutable version; earlier versions stay readable, oldest first", async () => {
    const f = fake();
    const scope = scopeOf();
    await f.service.replace({
      scope,
      codes: ["COLD_STORAGE", "DRY_GOODS"],
      expectedVersion: 0,
      correlationId: "c",
    });
    await f.service.replace({
      scope,
      codes: ["DRY_GOODS"],
      expectedVersion: 1,
      correlationId: "c",
    });
    await f.service.replace({
      scope,
      codes: [],
      expectedVersion: 2,
      correlationId: "c",
    });
    const all = await f.service.listVersions(scope);
    assert.deepEqual(
      all.map((v) => v.version),
      [1, 2, 3],
    );
    assert.deepEqual(
      all.map((v) => v.codes),
      [["COLD_STORAGE", "DRY_GOODS"], ["DRY_GOODS"], []],
    );
    assert.deepEqual((await f.service.getCurrent(scope))?.version, 3);
  });
});

describe("capabilities: event content (FR-034)", () => {
  test("NgoCapabilitiesChanged carries the new versions and the full code set, and nothing else", async () => {
    const f = fake();
    const scope = scopeOf();
    await f.service.replace({
      scope,
      codes: ["COLD_STORAGE", "DRY_GOODS"],
      expectedVersion: 0,
      correlationId: "corr-1",
    });
    await f.service.replace({
      scope,
      codes: ["DRY_GOODS"],
      expectedVersion: 1,
      correlationId: "corr-2",
    });
    assert.equal(f.outbox.length, 2);
    f.outbox.forEach((event, i) => {
      assert.equal(event["eventType"], "NgoCapabilitiesChanged");
      assert.equal(event["producer"], "organization-service");
      assert.equal(event["aggregateId"], ORG);
      assert.equal(event["correlationId"], `corr-${i + 1}`);
      assert.equal(event["occurredAt"], "2030-01-02T03:04:05.000Z");
      assert.deepEqual(Object.keys(event["payload"]).sort(), [
        "aggregateVersion",
        "capabilityVersion",
        "codes",
        "organizationId",
      ]);
      assert.equal(event["payload"]["organizationId"], ORG);
      assert.equal(event["payload"]["aggregateVersion"], 4 + i);
      assert.equal(event["payload"]["capabilityVersion"], 1 + i);
    });
    assert.deepEqual(f.outbox[0]?.["payload"]["codes"], [
      "COLD_STORAGE",
      "DRY_GOODS",
    ]);
    assert.deepEqual(f.outbox[1]?.["payload"]["codes"], ["DRY_GOODS"]);
    assert.deepEqual(
      f.audit.map((a) => a["metadata"]["capabilityVersion"]),
      [1, 2],
    );
  });

  test("invalid codes emit no event and store no version", async () => {
    const f = fake();
    for (const codes of [["lower"], ["A", "A"]]) {
      assert.equal(
        await codeOf(
          f.service.replace({
            scope: scopeOf(),
            codes,
            expectedVersion: 0,
            correlationId: "c",
          }),
        ),
        "VALIDATION_FAILED",
      );
    }
    assert.equal(f.outbox.length, 0);
    assert.equal(f.versions.length, 0);
  });
});

describe("capabilities: PostgreSQL integration", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let ngoOrg = "";
  let donorOrg = "";
  const admin = randomUUID();
  const donorAdmin = randomUUID();

  before(async () => {
    h = await createHarness();
    ngoOrg = await h.newOrganization(admin, "NGO");
    donorOrg = await h.newOrganization(donorAdmin, "DONOR");
  });

  after(async () => {
    if (h === undefined) return;
    await h.admin.query(
      "DELETE FROM organization.capability_version WHERE organization_id = ANY($1::uuid[])",
      [h.orgIds],
    );
    await h.admin.query(
      "DELETE FROM organization.outbox WHERE payload->'payload'->>'organizationId' = ANY($1::text[])",
      [h.orgIds],
    );
    await h.admin.query(
      "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
      [[admin, donorAdmin]],
    );
    await h.admin.query(
      "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
      [[admin, donorAdmin]],
    );
    await h.close();
  });

  const service = () => createManageCapabilities({ uow: h.uow, catalog });
  const scope = () =>
    createTenantScope({
      organizationId: ngoOrg,
      callerUserId: admin,
      callerRole: "NGO_ADMIN",
    });

  test("DONOR is rejected and no capability row exists", async () => {
    const donorScope = createTenantScope({
      organizationId: donorOrg,
      callerUserId: donorAdmin,
      callerRole: "DONOR_ADMIN",
    });
    assert.equal(
      await codeOf(
        service().replace({
          scope: donorScope,
          codes: ["A"],
          expectedVersion: 0,
          correlationId: "c",
        }),
      ),
      "ORGANIZATION_TYPE_NOT_ALLOWED",
    );
    const n = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.capability_version WHERE organization_id = $1",
      [donorOrg],
    );
    assert.equal(n.rows[0]?.["n"], 0);
  });

  test("versions 1..3 are stored, earlier rows stay unchanged, and events carry the full set", async () => {
    const correlationId = randomUUID();
    const r1 = await service().replace({
      scope: scope(),
      codes: ["COLD_STORAGE", "DRY_GOODS"],
      expectedVersion: 0,
      correlationId,
    });
    const r2 = await service().replace({
      scope: scope(),
      codes: ["DRY_GOODS"],
      expectedVersion: 1,
      correlationId,
    });
    const r3 = await service().replace({
      scope: scope(),
      codes: [],
      expectedVersion: 2,
      correlationId,
    });
    assert.deepEqual(
      [r1.capabilityVersion, r2.capabilityVersion, r3.capabilityVersion],
      [1, 2, 3],
    );
    assert.equal(r3.aggregateVersion, r1.aggregateVersion + 2);

    const rows = await h.admin.query(
      "SELECT version, codes FROM organization.capability_version WHERE organization_id = $1 ORDER BY version",
      [ngoOrg],
    );
    assert.deepEqual(
      rows.rows.map((r) => [
        r["version"],
        [...(r["codes"] as string[])].sort(),
      ]),
      [
        [1, ["COLD_STORAGE", "DRY_GOODS"]],
        [2, ["DRY_GOODS"]],
        [3, []],
      ],
    );

    const events = await h.admin.query(
      "SELECT payload FROM organization.outbox WHERE event_type = 'NgoCapabilitiesChanged' AND payload->'payload'->>'organizationId' = $1 ORDER BY (payload->'payload'->>'capabilityVersion')::int",
      [ngoOrg],
    );
    const payloads = events.rows.map(
      (e) => (e["payload"] as { payload: any }).payload,
    );
    assert.deepEqual(
      payloads.map((p) => p.capabilityVersion),
      [1, 2, 3],
    );
    assert.deepEqual(
      payloads.map((p) => p.aggregateVersion),
      [r1.aggregateVersion, r2.aggregateVersion, r3.aggregateVersion],
    );
    assert.deepEqual([...payloads[0].codes].sort(), [
      "COLD_STORAGE",
      "DRY_GOODS",
    ]);
    assert.deepEqual(payloads[2].codes, []);
  });

  test("a stale expectedVersion is VERSION_CONFLICT and leaves versions, events and aggregate unchanged", async () => {
    const count = async (sql: string) =>
      (await h.admin.query(sql, [ngoOrg])).rows[0]?.["n"];
    const versionsSql =
      "SELECT count(*)::int AS n FROM organization.capability_version WHERE organization_id = $1";
    const eventsSql =
      "SELECT count(*)::int AS n FROM organization.outbox WHERE event_type = 'NgoCapabilitiesChanged' AND payload->'payload'->>'organizationId' = $1";
    const aggSql =
      "SELECT aggregate_version AS n FROM organization.organization WHERE id = $1";
    const before = [
      await count(versionsSql),
      await count(eventsSql),
      await count(aggSql),
    ];
    for (const expectedVersion of [0, 2, 4]) {
      assert.equal(
        await codeOf(
          service().replace({
            scope: scope(),
            codes: ["X"],
            expectedVersion,
            correlationId: "c",
          }),
        ),
        "VERSION_CONFLICT",
        String(expectedVersion),
      );
    }
    assert.deepEqual(
      [await count(versionsSql), await count(eventsSql), await count(aggSql)],
      before,
    );
  });

  test("two concurrent replaces from the same version produce exactly one new version", async () => {
    const results = await Promise.allSettled([
      service().replace({
        scope: scope(),
        codes: ["P"],
        expectedVersion: 3,
        correlationId: "c",
      }),
      service().replace({
        scope: scope(),
        codes: ["Q"],
        expectedVersion: 3,
        correlationId: "c",
      }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const rejected = results.find(
      (r) => r.status === "rejected",
    ) as PromiseRejectedResult;
    assert.ok(rejected.reason instanceof AppError);
    assert.equal((rejected.reason as AppError).code, "VERSION_CONFLICT");
    const n = await h.admin.query(
      "SELECT max(version)::int AS m, count(*)::int AS n FROM organization.capability_version WHERE organization_id = $1",
      [ngoOrg],
    );
    assert.deepEqual(n.rows[0], { m: 4, n: 4 });
  });
});
