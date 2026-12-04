import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import {
  createManageServiceAreas,
  limitsFromPolicy,
} from "../src/modules/organization/application/manage-service-areas.ts";
import { createTenantScope } from "../src/modules/organization/domain/tenant-scope.ts";
import type { OrganizationPolicyConfig } from "../src/modules/organization/infrastructure/policy/policy-config.ts";
import { parseServiceAreaBody } from "../src/modules/organization/presentation/routes/service-areas.router.ts";

// Test-only policy values. OD-08 is unset by the Product Owner; these are never production defaults.
const TEST_POLICY: OrganizationPolicyConfig = {
  serviceAreaMaxRadiusMeters: 10_000,
  serviceAreaMaxVertices: 8,
  serviceAreaMaxPerOrganization: 3,
};

const ORG = "11111111-1111-4111-8111-111111111111";
const scope = createTenantScope({
  organizationId: ORG,
  callerUserId: "user-1",
  callerRole: "NGO_ADMIN",
});
const CIRCLE = {
  kind: "RADIUS",
  center: { lat: 10, lng: 20 },
  radiusMeters: 500,
} as const;

/**
 * Minimal unit of work: the paths under test throw before any area is written, so only the
 * organization lookup is needed. Anything else reached would throw, failing the test loudly.
 */
function uowFor(type: "DONOR" | "NGO") {
  const touched: string[] = [];
  const repositories = {
    organizations: {
      findById: () =>
        Promise.resolve({
          id: ORG,
          organizationType: type,
          aggregateVersion: 1,
        }),
    },
    serviceAreas: {
      countActive: () => {
        touched.push("countActive");
        return Promise.resolve(0);
      },
      create: () => {
        touched.push("create");
        return Promise.reject(new Error("must not write"));
      },
    },
  };
  const uow = {
    run: (work: (context: unknown) => Promise<unknown>) =>
      work({ repositories }),
    asCommonUnitOfWork: () => {
      throw new Error("unused");
    },
  };
  return { uow, touched };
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

describe("limitsFromPolicy (FR-033)", () => {
  test("returns null when any of the three limits is unset", () => {
    assert.equal(limitsFromPolicy({}), null);
    for (const key of Object.keys(TEST_POLICY)) {
      const { [key]: _omitted, ...rest } = TEST_POLICY as Record<
        string,
        number
      >;
      assert.equal(limitsFromPolicy(rest), null, key);
    }
  });
  test("maps the three policy fields when all are set", () => {
    assert.deepEqual(limitsFromPolicy(TEST_POLICY), {
      maxRadiusMeters: 10_000,
      maxVertices: 8,
      maxAreasPerOrganization: 3,
    });
  });
});

describe("manage service areas use case, rejection paths", () => {
  const input = { scope, geometry: CIRCLE, correlationId: "c1" };

  test("DONOR is rejected with ORGANIZATION_TYPE_NOT_ALLOWED before the policy check", async () => {
    const { uow } = uowFor("DONOR");
    const service = createManageServiceAreas({
      uow: uow as never,
      policy: () => ({}),
    });
    assert.equal(
      await codeOf(service.create(input)),
      "ORGANIZATION_TYPE_NOT_ALLOWED",
    );
    assert.equal(
      await codeOf(
        service.remove({ scope, serviceAreaId: ORG, correlationId: "c" }),
      ),
      "ORGANIZATION_TYPE_NOT_ALLOWED",
    );
  });

  test("unset limits return POLICY_NOT_CONFIGURED and write nothing", async () => {
    const { uow, touched } = uowFor("NGO");
    const service = createManageServiceAreas({
      uow: uow as never,
      policy: () => ({}),
    });
    assert.equal(await codeOf(service.create(input)), "POLICY_NOT_CONFIGURED");
    assert.equal(
      await codeOf(service.update({ ...input, serviceAreaId: ORG })),
      "POLICY_NOT_CONFIGURED",
    );
    assert.equal(
      await codeOf(
        service.remove({ scope, serviceAreaId: ORG, correlationId: "c" }),
      ),
      "POLICY_NOT_CONFIGURED",
    );
    assert.deepEqual(touched, []);
  });

  test("one unset limit is enough to fail closed", async () => {
    const { uow } = uowFor("NGO");
    const service = createManageServiceAreas({
      uow: uow as never,
      policy: () =>
        ({ ...TEST_POLICY, serviceAreaMaxVertices: undefined }) as never,
    });
    assert.equal(await codeOf(service.create(input)), "POLICY_NOT_CONFIGURED");
  });

  test("invalid geometry is VALIDATION_FAILED before any write", async () => {
    const { uow, touched } = uowFor("NGO");
    const service = createManageServiceAreas({
      uow: uow as never,
      policy: () => TEST_POLICY,
    });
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
      await codeOf(service.create({ ...input, geometry: bowtie })),
      "VALIDATION_FAILED",
    );
    const tooBig = { ...CIRCLE, radiusMeters: 10_001 };
    assert.equal(
      await codeOf(service.create({ ...input, geometry: tooBig })),
      "VALIDATION_FAILED",
    );
    assert.deepEqual(touched, []);
  });
});

describe("parseServiceAreaBody", () => {
  test("accepts both geometry kinds", () => {
    assert.equal(parseServiceAreaBody(CIRCLE).kind, "RADIUS");
    const polygon = parseServiceAreaBody({
      kind: "POLYGON",
      vertices: [
        { lat: 0, lng: 0 },
        { lat: 0, lng: 1 },
        { lat: 1, lng: 0 },
      ],
    });
    assert.equal(polygon.kind, "POLYGON");
  });
  test("rejects unknown kinds, extra fields and wrong types without echoing values", () => {
    for (const body of [
      { kind: "CIRCLE" },
      { ...CIRCLE, extra: 1 },
      { ...CIRCLE, radiusMeters: "500" },
      null,
    ]) {
      assert.throws(
        () => parseServiceAreaBody(body),
        (error: unknown) =>
          error instanceof AppError &&
          error.code === "VALIDATION_FAILED" &&
          !JSON.stringify(error.details).includes("CIRCLE"),
      );
    }
  });
});
