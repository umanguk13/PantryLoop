import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { createManageServiceAreas } from "../src/modules/organization/application/manage-service-areas.ts";
import { createTenantScope } from "../src/modules/organization/domain/tenant-scope.ts";
import type { OrganizationPolicyConfig } from "../src/modules/organization/infrastructure/policy/policy-config.ts";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";

// PL-003 task 8.3, service areas (FR-030 to FR-033). Consolidates the gaps left by
// manage-service-areas.test.ts and integration/service-areas.test.ts:
//   - unit section: type restriction, geometry validity matrix, stale version, event content,
//     all against an in-memory unit of work that records what is written;
//   - PostGIS section (gated on the database URLs): both geometry kinds stored and queried as
//     real geography values.
// Policy values are TEST-ONLY (OD-08 is unset by the Product Owner).

const POLICY: OrganizationPolicyConfig = {
  serviceAreaMaxRadiusMeters: 10_000,
  serviceAreaMaxVertices: 6,
  serviceAreaMaxPerOrganization: 3,
};

const ORG = "11111111-1111-4111-8111-111111111111";
const CIRCLE = {
  kind: "RADIUS",
  center: { lat: 12.97, lng: 77.59 },
  radiusMeters: 2_000,
} as const;
const SQUARE = {
  kind: "POLYGON",
  vertices: [
    { lat: 13.0, lng: 77.5 },
    { lat: 13.0, lng: 77.6 },
    { lat: 13.1, lng: 77.6 },
    { lat: 13.1, lng: 77.5 },
  ],
} as const;

type Geometry =
  | typeof CIRCLE
  | typeof SQUARE
  | { kind: "RADIUS" | "POLYGON"; [k: string]: unknown };

function scopeOf(role: "NGO_ADMIN" | "DONOR_ADMIN" = "NGO_ADMIN", org = ORG) {
  return createTenantScope({
    organizationId: org,
    callerUserId: "user-1",
    callerRole: role,
  });
}

interface FakeOptions {
  type?: "DONOR" | "NGO" | "DELIVERY_PARTNER";
  /** When true the optimistic version bump reports no row updated (a concurrent writer won). */
  staleVersion?: boolean;
}

/** In-memory unit of work holding areas, the aggregate version, audit records and outbox events. */
function fake(options: FakeOptions = {}) {
  const areas: Array<{ id: string; active: boolean; geometry: unknown }> = [];
  const outbox: Array<Record<string, any>> = [];
  const audit: Array<Record<string, any>> = [];
  let version = 5;
  let ids = 0;
  const repositories = {
    organizations: {
      findById: () =>
        Promise.resolve({
          id: ORG,
          organizationType: options.type ?? "NGO",
          aggregateVersion: version,
        }),
      updatePublicProfile: (_scope: unknown, expected: number) => {
        if (options.staleVersion === true || expected !== version)
          return Promise.resolve(false);
        version += 1;
        return Promise.resolve(true);
      },
    },
    serviceAreas: {
      countActive: () => Promise.resolve(areas.filter((a) => a.active).length),
      findById: (_s: unknown, id: string) =>
        Promise.resolve(areas.find((a) => a.id === id) ?? null),
      create: (_s: unknown, geometry: unknown) => {
        const id = `area-${(ids += 1)}`;
        areas.push({ id, active: true, geometry });
        return Promise.resolve(id);
      },
      deactivate: (_s: unknown, id: string) => {
        const area = areas.find((a) => a.id === id && a.active);
        if (area === undefined) return Promise.resolve(false);
        area.active = false;
        return Promise.resolve(true);
      },
      list: () => Promise.resolve(areas.map((a) => ({ ...a }))),
    },
  };
  const uow = {
    run: async (work: (context: unknown) => Promise<unknown>) => {
      // Mimic transaction rollback: restore state when the work throws.
      const snapshot = {
        areas: areas.map((a) => ({ ...a })),
        outbox: outbox.length,
        audit: audit.length,
        version,
      };
      try {
        return await work({
          repositories,
          audit: {
            record: (r: Record<string, any>) =>
              Promise.resolve(void audit.push(r)),
          },
          outbox: {
            add: (e: Record<string, any>) =>
              Promise.resolve(void outbox.push(e)),
          },
        });
      } catch (error) {
        areas.splice(0, areas.length, ...snapshot.areas);
        outbox.length = snapshot.outbox;
        audit.length = snapshot.audit;
        version = snapshot.version;
        throw error;
      }
    },
  };
  const service = createManageServiceAreas({
    uow: uow as never,
    policy: () => POLICY,
    now: () => new Date("2030-01-02T03:04:05.000Z"),
    newId: () => "00000000-0000-4000-8000-000000000001",
  });
  return { service, areas, outbox, audit, version: () => version };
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

describe("service areas: type restriction (FR-031)", () => {
  for (const type of ["DONOR"] as const) {
    test(`${type} organizations are rejected on create, update and remove with nothing written`, async () => {
      const f = fake({ type });
      const scope = scopeOf("DONOR_ADMIN");
      const base = { scope, correlationId: "c" };
      assert.equal(
        await codeOf(f.service.create({ ...base, geometry: CIRCLE })),
        "ORGANIZATION_TYPE_NOT_ALLOWED",
      );
      assert.equal(
        await codeOf(
          f.service.update({ ...base, serviceAreaId: "x", geometry: CIRCLE }),
        ),
        "ORGANIZATION_TYPE_NOT_ALLOWED",
      );
      assert.equal(
        await codeOf(f.service.remove({ ...base, serviceAreaId: "x" })),
        "ORGANIZATION_TYPE_NOT_ALLOWED",
      );
      assert.equal(f.areas.length, 0);
      assert.equal(f.outbox.length, 0);
      assert.equal(f.version(), 5);
    });
  }

  test("NGO and DELIVERY_PARTNER organizations are allowed", async () => {
    for (const type of ["NGO", "DELIVERY_PARTNER"] as const) {
      const f = fake({ type });
      const result = await f.service.create({
        scope: scopeOf(),
        geometry: CIRCLE,
        correlationId: "c",
      });
      assert.equal(result.aggregateVersion, 6, type);
    }
  });
});

describe("service areas: geometry validity (FR-032)", () => {
  const ring = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      lat: 10 + Math.sin((i / n) * 2 * Math.PI),
      lng: 20 + Math.cos((i / n) * 2 * Math.PI),
    }));
  const invalid: Array<[string, Geometry]> = [
    [
      "self-intersecting polygon",
      {
        kind: "POLYGON",
        vertices: [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 1 },
          { lat: 0, lng: 1 },
          { lat: 1, lng: 0 },
        ],
      },
    ],
    [
      "polygon with two vertices",
      {
        kind: "POLYGON",
        vertices: [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 1 },
        ],
      },
    ],
    ["polygon over the vertex limit", { kind: "POLYGON", vertices: ring(7) }],
    [
      "polygon with latitude out of range",
      {
        kind: "POLYGON",
        vertices: [
          { lat: 91, lng: 0 },
          { lat: 0, lng: 1 },
          { lat: 1, lng: 0 },
        ],
      },
    ],
    [
      "polygon with longitude out of range",
      {
        kind: "POLYGON",
        vertices: [
          { lat: 0, lng: 181 },
          { lat: 0, lng: 1 },
          { lat: 1, lng: 0 },
        ],
      },
    ],
    [
      "radius of zero",
      { kind: "RADIUS", center: { lat: 1, lng: 1 }, radiusMeters: 0 },
    ],
    [
      "negative radius",
      { kind: "RADIUS", center: { lat: 1, lng: 1 }, radiusMeters: -5 },
    ],
    [
      "radius over the limit",
      { kind: "RADIUS", center: { lat: 1, lng: 1 }, radiusMeters: 10_001 },
    ],
    [
      "radius with latitude out of range",
      { kind: "RADIUS", center: { lat: -90.5, lng: 0 }, radiusMeters: 10 },
    ],
    [
      "radius with longitude out of range",
      { kind: "RADIUS", center: { lat: 0, lng: -180.5 }, radiusMeters: 10 },
    ],
    [
      "radius with a non-finite center",
      { kind: "RADIUS", center: { lat: Number.NaN, lng: 0 }, radiusMeters: 10 },
    ],
  ];

  for (const [name, geometry] of invalid) {
    test(`${name} is VALIDATION_FAILED on create and update and writes nothing`, async () => {
      const f = fake();
      const scope = scopeOf();
      const seeded = await f.service.create({
        scope,
        geometry: CIRCLE,
        correlationId: "c",
      });
      const events = f.outbox.length;
      assert.equal(
        await codeOf(
          f.service.create({
            scope,
            geometry: geometry as never,
            correlationId: "c",
          }),
        ),
        "VALIDATION_FAILED",
      );
      assert.equal(
        await codeOf(
          f.service.update({
            scope,
            serviceAreaId: seeded.serviceAreaId as string,
            geometry: geometry as never,
            correlationId: "c",
          }),
        ),
        "VALIDATION_FAILED",
      );
      assert.equal(f.version(), 6);
      assert.equal(f.outbox.length, events);
      assert.deepEqual(
        f.areas.map((a) => a.active),
        [true],
        "the existing area is untouched",
      );
    });
  }

  test("boundary values are accepted: radius at the limit, polygon at the vertex limit", async () => {
    const f = fake();
    const scope = scopeOf();
    await f.service.create({
      scope,
      geometry: { ...CIRCLE, radiusMeters: 10_000 },
      correlationId: "c",
    });
    await f.service.create({
      scope,
      geometry: { kind: "POLYGON", vertices: ring(6) },
      correlationId: "c",
    });
    assert.equal(f.areas.length, 2);
  });

  test("the per-organization maximum rejects the next create but not a replacing update", async () => {
    const f = fake();
    const scope = scopeOf();
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      ids.push(
        (
          await f.service.create({
            scope,
            geometry: CIRCLE,
            correlationId: "c",
          })
        ).serviceAreaId as string,
      );
    }
    assert.equal(
      await codeOf(
        f.service.create({ scope, geometry: CIRCLE, correlationId: "c" }),
      ),
      "VALIDATION_FAILED",
    );
    const swapped = await f.service.update({
      scope,
      serviceAreaId: ids[0] as string,
      geometry: SQUARE,
      correlationId: "c",
    });
    assert.equal(swapped.activeServiceAreaIds.length, 3);
  });
});

describe("service areas: stale version", () => {
  test("a lost optimistic version bump is VERSION_CONFLICT on create, update and remove and rolls everything back", async () => {
    const live = fake();
    const scope = scopeOf();
    const seeded = await live.service.create({
      scope,
      geometry: CIRCLE,
      correlationId: "c",
    });

    const stale = fake({ staleVersion: true });
    stale.areas.push({ id: "pre", active: true, geometry: CIRCLE });
    const base = { scope, correlationId: "c" };
    assert.equal(
      await codeOf(stale.service.create({ ...base, geometry: CIRCLE })),
      "VERSION_CONFLICT",
    );
    assert.equal(
      await codeOf(
        stale.service.update({
          ...base,
          serviceAreaId: "pre",
          geometry: SQUARE,
        }),
      ),
      "VERSION_CONFLICT",
    );
    assert.equal(
      await codeOf(stale.service.remove({ ...base, serviceAreaId: "pre" })),
      "VERSION_CONFLICT",
    );
    assert.deepEqual(stale.areas, [
      { id: "pre", active: true, geometry: CIRCLE },
    ]);
    assert.equal(stale.outbox.length, 0);
    assert.equal(stale.audit.length, 0);
    assert.equal(seeded.aggregateVersion, 6);
  });
});

describe("service areas: event content (FR-030)", () => {
  test("each change emits OrganizationServiceAreaChanged with the new version and the full active set", async () => {
    const f = fake();
    const scope = scopeOf();
    const a = await f.service.create({
      scope,
      geometry: CIRCLE,
      correlationId: "corr-1",
    });
    const b = await f.service.create({
      scope,
      geometry: SQUARE,
      correlationId: "corr-2",
    });
    const updated = await f.service.update({
      scope,
      serviceAreaId: a.serviceAreaId as string,
      geometry: { ...CIRCLE, radiusMeters: 5 },
      correlationId: "corr-3",
    });
    const removed = await f.service.remove({
      scope,
      serviceAreaId: b.serviceAreaId as string,
      correlationId: "corr-4",
    });

    assert.equal(f.outbox.length, 4);
    const expectedActive = [
      [a.serviceAreaId],
      [a.serviceAreaId, b.serviceAreaId],
      [b.serviceAreaId, updated.serviceAreaId],
      [updated.serviceAreaId],
    ];
    f.outbox.forEach((event, i) => {
      assert.equal(event["eventType"], "OrganizationServiceAreaChanged");
      assert.equal(event["producer"], "organization-service");
      assert.equal(event["aggregateId"], ORG);
      assert.equal(event["correlationId"], `corr-${i + 1}`);
      assert.equal(event["occurredAt"], "2030-01-02T03:04:05.000Z");
      assert.deepEqual(Object.keys(event["payload"]).sort(), [
        "activeServiceAreaIds",
        "aggregateVersion",
        "organizationId",
      ]);
      assert.equal(event["payload"]["organizationId"], ORG);
      assert.equal(event["payload"]["aggregateVersion"], 6 + i);
      assert.deepEqual(
        [...event["payload"]["activeServiceAreaIds"]].sort(),
        [...(expectedActive[i] as string[])].sort(),
      );
    });
    assert.deepEqual(removed.activeServiceAreaIds, [updated.serviceAreaId]);
  });

  test("the event carries identifiers only, never coordinates", async () => {
    const f = fake();
    await f.service.create({
      scope: scopeOf(),
      geometry: CIRCLE,
      correlationId: "c",
    });
    const text = JSON.stringify(f.outbox[0]);
    assert.ok(
      !text.includes("12.97") &&
        !text.includes("77.59") &&
        !text.includes("radius"),
    );
  });

  test("the audit record names the change kind and the area", async () => {
    const f = fake();
    const scope = scopeOf();
    const a = await f.service.create({
      scope,
      geometry: CIRCLE,
      correlationId: "c",
    });
    await f.service.remove({
      scope,
      serviceAreaId: a.serviceAreaId as string,
      correlationId: "c",
    });
    assert.deepEqual(
      f.audit.map((r) => r["metadata"]["changeKind"]),
      ["CREATED", "REMOVED"],
    );
    assert.ok(
      f.audit.every(
        (r) =>
          r["action"] === "service_area.change" && r["outcome"] === "SUCCESS",
      ),
    );
  });

  test("a rejected write emits no event", async () => {
    const f = fake({ type: "DONOR" });
    await codeOf(
      f.service.create({
        scope: scopeOf("DONOR_ADMIN"),
        geometry: CIRCLE,
        correlationId: "c",
      }),
    );
    assert.equal(f.outbox.length, 0);
    assert.equal(f.audit.length, 0);
  });
});

describe(
  "service areas: PostGIS integration, both geometry kinds",
  { skip: SKIP_REASON },
  () => {
    let h: Harness;
    let policy: OrganizationPolicyConfig = POLICY;
    let org = "";
    let donorOrg = "";
    const admin = randomUUID();
    const donorAdmin = randomUUID();

    before(async () => {
      h = await createHarness();
      org = await h.newOrganization(admin, "NGO");
      donorOrg = await h.newOrganization(donorAdmin, "DONOR");
    });

    after(async () => {
      if (h === undefined) return;
      await h.admin.query(
        "DELETE FROM organization.service_area WHERE organization_id = ANY($1::uuid[])",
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

    function service() {
      return createManageServiceAreas({ uow: h.uow, policy: () => policy });
    }
    const scope = () =>
      createTenantScope({
        organizationId: org,
        callerUserId: admin,
        callerRole: "NGO_ADMIN",
      });

    test("a RADIUS area is stored as center and radius and answers ST_DWithin by metres", async () => {
      const r = await service().create({
        scope: scope(),
        geometry: CIRCLE,
        correlationId: randomUUID(),
      });
      const row = await h.admin.query(
        `SELECT kind, center_lat, center_lng, radius_meters, polygon IS NULL AS no_polygon, active,
              ST_DWithin(ST_SetSRID(ST_MakePoint(center_lng, center_lat), 4326)::geography,
                         ST_SetSRID(ST_MakePoint(77.59, 12.98), 4326)::geography, radius_meters) AS near,
              ST_DWithin(ST_SetSRID(ST_MakePoint(center_lng, center_lat), 4326)::geography,
                         ST_SetSRID(ST_MakePoint(77.70, 12.97), 4326)::geography, radius_meters) AS far
         FROM organization.service_area WHERE id = $1`,
        [r.serviceAreaId],
      );
      assert.deepEqual(row.rows[0], {
        kind: "RADIUS",
        center_lat: 12.97,
        center_lng: 77.59,
        radius_meters: 2_000,
        no_polygon: true,
        active: true,
        near: true, // about 1.1 km north
        far: false, // about 12 km east
      });
    });

    test("a POLYGON area is stored as a closed valid geography polygon and contains inside points only", async () => {
      const r = await service().create({
        scope: scope(),
        geometry: SQUARE,
        correlationId: randomUUID(),
      });
      const row = await h.admin.query(
        `SELECT kind, center_lat, radius_meters,
              ST_GeometryType(polygon::geometry) AS gtype,
              ST_SRID(polygon::geometry) AS srid,
              ST_IsValid(polygon::geometry) AS valid,
              ST_NPoints(polygon::geometry) AS npoints,
              ST_Intersects(polygon, ST_SetSRID(ST_MakePoint(77.55, 13.05), 4326)::geography) AS inside,
              ST_Intersects(polygon, ST_SetSRID(ST_MakePoint(78.5, 13.05), 4326)::geography) AS outside
         FROM organization.service_area WHERE id = $1`,
        [r.serviceAreaId],
      );
      assert.deepEqual(row.rows[0], {
        kind: "POLYGON",
        center_lat: null,
        radius_meters: null,
        gtype: "ST_Polygon",
        srid: 4326,
        valid: true,
        npoints: 5, // four vertices plus the closing point
        inside: true,
        outside: false,
      });
    });

    test("both kinds read back through the repository with the original coordinates", async () => {
      const items = await service().list(scope());
      const radius = items.find((i) => i.kind === "RADIUS") as any;
      const polygon = items.find((i) => i.kind === "POLYGON") as any;
      assert.deepEqual(radius.center, CIRCLE.center);
      assert.equal(radius.radiusMeters, 2_000);
      assert.deepEqual(
        new Set(polygon.vertices.map((p: any) => `${p.lat},${p.lng}`)),
        new Set(SQUARE.vertices.map((p) => `${p.lat},${p.lng}`)),
      );
    });

    test("update keeps the replaced geometry as an inactive row and the event lists only the active ids", async () => {
      const before = await service().list(scope());
      const poly = before.find((i) => i.kind === "POLYGON") as any;
      const moved = await service().update({
        scope: scope(),
        serviceAreaId: poly.id,
        geometry: {
          kind: "RADIUS",
          center: { lat: 1, lng: 2 },
          radiusMeters: 750,
        },
        correlationId: randomUUID(),
      });
      const old = await h.admin.query(
        "SELECT active, polygon IS NOT NULL AS has_polygon FROM organization.service_area WHERE id = $1",
        [poly.id],
      );
      assert.deepEqual(old.rows, [{ active: false, has_polygon: true }]);
      const events = await h.admin.query(
        "SELECT payload FROM organization.outbox WHERE event_type = 'OrganizationServiceAreaChanged' AND payload->'payload'->>'organizationId' = $1 ORDER BY (payload->'payload'->>'aggregateVersion')::int DESC LIMIT 1",
        [org],
      );
      const payload = (events.rows[0]?.["payload"] as { payload: any }).payload;
      assert.equal(payload.aggregateVersion, moved.aggregateVersion);
      assert.deepEqual(
        [...payload.activeServiceAreaIds].sort(),
        [...moved.activeServiceAreaIds].sort(),
      );
      assert.ok(!payload.activeServiceAreaIds.includes(poly.id));
      assert.ok(payload.activeServiceAreaIds.includes(moved.serviceAreaId));
    });

    test("invalid geometry never reaches PostGIS and the aggregate version does not move", async () => {
      const versionOf = async () =>
        (
          await h.admin.query(
            "SELECT aggregate_version FROM organization.organization WHERE id = $1",
            [org],
          )
        ).rows[0]?.["aggregate_version"];
      const v = await versionOf();
      const rows = async () =>
        (
          await h.admin.query(
            "SELECT count(*)::int AS n FROM organization.service_area WHERE organization_id = $1",
            [org],
          )
        ).rows[0]?.["n"];
      const n = await rows();
      const bowtie = {
        kind: "POLYGON",
        vertices: [
          { lat: 0, lng: 0 },
          { lat: 1, lng: 1 },
          { lat: 0, lng: 1 },
          { lat: 1, lng: 0 },
        ],
      } as const;
      assert.equal(
        await codeOf(
          service().create({
            scope: scope(),
            geometry: bowtie,
            correlationId: "c",
          }),
        ),
        "VALIDATION_FAILED",
      );
      assert.equal(await versionOf(), v);
      assert.equal(await rows(), n);
    });

    test("a DONOR organization is rejected and stores nothing", async () => {
      const donorScope = createTenantScope({
        organizationId: donorOrg,
        callerUserId: donorAdmin,
        callerRole: "DONOR_ADMIN",
      });
      assert.equal(
        await codeOf(
          service().create({
            scope: donorScope,
            geometry: CIRCLE,
            correlationId: "c",
          }),
        ),
        "ORGANIZATION_TYPE_NOT_ALLOWED",
      );
      const n = await h.admin.query(
        "SELECT count(*)::int AS n FROM organization.service_area WHERE organization_id = $1",
        [donorOrg],
      );
      assert.equal(n.rows[0]?.["n"], 0);
    });

    test("unset policy fails closed without touching the database", async () => {
      policy = {};
      try {
        assert.equal(
          await codeOf(
            service().create({
              scope: scope(),
              geometry: CIRCLE,
              correlationId: "c",
            }),
          ),
          "POLICY_NOT_CONFIGURED",
        );
      } finally {
        policy = POLICY;
      }
    });
  },
);
