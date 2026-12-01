import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { createManageCapabilities } from "../src/modules/organization/application/manage-capabilities.ts";
import { createTenantScope } from "../src/modules/organization/domain/tenant-scope.ts";
import { createWellFormedCapabilityCatalog } from "../src/modules/organization/infrastructure/policy/capability-catalog.ts";
import { parseCapabilitiesBody } from "../src/modules/organization/presentation/routes/capabilities.router.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const scope = createTenantScope({
  organizationId: ORG,
  callerUserId: "user-1",
  callerRole: "NGO_ADMIN",
});
const catalog = createWellFormedCapabilityCatalog();

function uowFor(type: "DONOR" | "NGO" | "DELIVERY_PARTNER", latestVersion = 0) {
  const touched: string[] = [];
  const repositories = {
    organizations: {
      findById: () =>
        Promise.resolve({
          id: ORG,
          organizationType: type,
          aggregateVersion: 1,
        }),
      updatePublicProfile: () => {
        touched.push("bump");
        return Promise.resolve(true);
      },
    },
    capabilities: {
      getLatest: () =>
        Promise.resolve(
          latestVersion === 0
            ? null
            : {
                version: latestVersion,
                codes: [],
                id: "x",
                organizationId: ORG,
                createdAt: new Date(),
              },
        ),
      appendVersion: () => {
        touched.push("append");
        return Promise.reject(new Error("must not write"));
      },
    },
  };
  const uow = {
    run: (work: (context: unknown) => Promise<unknown>) =>
      work({ repositories }),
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

describe("well-formed capability catalog (FR-036)", () => {
  test("accepts well-formed unique codes and the empty set", () => {
    assert.deepEqual(catalog.validate(["COLD_STORAGE", "A1"]), { valid: true });
    assert.deepEqual(catalog.validate([]), { valid: true });
  });
  test("rejects malformed, duplicate and oversized sets", () => {
    for (const bad of ["lower", "1ABC", "HAS SPACE", "", "A".repeat(65)]) {
      assert.deepEqual(
        catalog.validate([bad]),
        { valid: false, violation: "MALFORMED_CODE" },
        bad,
      );
    }
    assert.deepEqual(catalog.validate(["A", "A"]), {
      valid: false,
      violation: "DUPLICATE_CODE",
    });
    const many = Array.from({ length: 201 }, (_, i) => `C${i}`);
    assert.deepEqual(catalog.validate(many), {
      valid: false,
      violation: "TOO_MANY_CODES",
    });
  });
});

describe("parseCapabilitiesBody", () => {
  test("accepts the expected shape", () => {
    assert.deepEqual(
      parseCapabilitiesBody({ expectedVersion: 0, codes: ["A"] }),
      {
        expectedVersion: 0,
        codes: ["A"],
      },
    );
  });
  test("rejects wrong shapes with VALIDATION_FAILED", () => {
    for (const body of [
      {},
      { expectedVersion: -1, codes: [] },
      { expectedVersion: 1.5, codes: [] },
      { expectedVersion: 0, codes: "A" },
      { expectedVersion: 0, codes: [], extra: true },
    ]) {
      assert.throws(
        () => parseCapabilitiesBody(body),
        (e: unknown) => e instanceof AppError && e.code === "VALIDATION_FAILED",
      );
    }
  });
});

describe("manage capabilities use case, rejection paths", () => {
  const input = {
    scope,
    codes: ["A"],
    expectedVersion: 0,
    correlationId: "c1",
  };

  test("DONOR and DELIVERY_PARTNER are rejected with ORGANIZATION_TYPE_NOT_ALLOWED (FR-035)", async () => {
    for (const type of ["DONOR", "DELIVERY_PARTNER"] as const) {
      const { uow, touched } = uowFor(type);
      const service = createManageCapabilities({ uow: uow as never, catalog });
      assert.equal(
        await codeOf(service.replace(input)),
        "ORGANIZATION_TYPE_NOT_ALLOWED",
      );
      assert.equal(
        await codeOf(service.listVersions(scope)),
        "ORGANIZATION_TYPE_NOT_ALLOWED",
      );
      assert.deepEqual(touched, []);
    }
  });

  test("a malformed code is VALIDATION_FAILED and writes nothing", async () => {
    const { uow, touched } = uowFor("NGO");
    const service = createManageCapabilities({ uow: uow as never, catalog });
    assert.equal(
      await codeOf(service.replace({ ...input, codes: ["bad"] })),
      "VALIDATION_FAILED",
    );
    assert.deepEqual(touched, []);
  });

  test("a stale expectedVersion is VERSION_CONFLICT and writes nothing", async () => {
    const { uow, touched } = uowFor("NGO", 2);
    const service = createManageCapabilities({ uow: uow as never, catalog });
    assert.equal(
      await codeOf(service.replace({ ...input, expectedVersion: 1 })),
      "VERSION_CONFLICT",
    );
    assert.equal(
      await codeOf(service.replace({ ...input, expectedVersion: 0 })),
      "VERSION_CONFLICT",
    );
    assert.deepEqual(touched, []);
  });
});
