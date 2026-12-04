/**
 * Property 7: Active-organization selection is membership-bound (PL-002 task 8.2).
 *
 * **Validates: Requirements 12, 13**
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import fc from "fast-check";
import {
  OrganizationContextResolver,
  resolveActiveOrganization,
} from "../src/authorization/organization-context.ts";
import {
  PLATFORM_ROLES,
  StubOrganizationServiceClient,
} from "../src/clients/organization-service-client.ts";
import type { Membership } from "../src/clients/organization-service-client.ts";

const NUM_RUNS = 200;

const orgId = fc.stringMatching(/^org-[a-z0-9]{1,8}$/);

const membershipFor = (organizationId: string): fc.Arbitrary<Membership> =>
  fc.record({
    organizationId: fc.constant(organizationId),
    organizationType: fc.constantFrom(
      "DONOR" as const,
      "NGO" as const,
      "DELIVERY_PARTNER" as const,
    ),
    role: fc.constantFrom(...PLATFORM_ROLES),
    organizationStatus: fc.constantFrom(
      "PENDING" as const,
      "VERIFIED" as const,
      "REJECTED" as const,
      "SUSPENDED" as const,
    ),
  });

/** Membership sets with unique organization ids (a caller holds one role per organization). */
const membershipSet = fc
  .uniqueArray(orgId, { maxLength: 6 })
  .chain((ids) =>
    fc
      .tuple(...ids.map((id) => membershipFor(id)))
      .map((m) => m as Membership[]),
  );

/** A requested header: a member id, an arbitrary string, or a near-miss of a member id. */
const requestedId = (memberships: readonly Membership[]) => {
  const arbs: fc.Arbitrary<string>[] = [
    orgId,
    fc.string({ maxLength: 20 }),
    fc.constant(""),
  ];
  for (const m of memberships) {
    arbs.push(
      fc.constant(m.organizationId),
      fc.constant(m.organizationId.toUpperCase()),
      fc.constant(` ${m.organizationId}`),
      fc.constant(`${m.organizationId} `),
      fc.constant(`${m.organizationId}x`),
    );
  }
  return fc.oneof(...arbs);
};

const isForbidden = (error: unknown): boolean =>
  error instanceof AppError &&
  error.status === 403 &&
  error.code === "FORBIDDEN";

describe("Property 7: active-organization selection is membership-bound", () => {
  it("resolveActiveOrganization accepts a header iff it is a member organization id", () => {
    fc.assert(
      fc.property(
        membershipSet.chain((ms) => fc.tuple(fc.constant(ms), requestedId(ms))),
        ([memberships, header]) => {
          const isMember = memberships.some((m) => m.organizationId === header);
          if (isMember) {
            const result = resolveActiveOrganization(memberships, header);
            assert.equal(result.activeOrganizationId, header);
            const expectedRoles = new Set(
              memberships
                .filter((m) => m.organizationId === header)
                .map((m) => m.role),
            );
            assert.deepEqual(new Set(result.roles), expectedRoles);
          } else {
            assert.throws(
              () => resolveActiveOrganization(memberships, header),
              isForbidden,
            );
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("rejects a non-string (repeated) header value with FORBIDDEN", () => {
    fc.assert(
      fc.property(
        membershipSet,
        fc.array(orgId, { minLength: 1, maxLength: 3 }),
        (memberships, values) => {
          assert.throws(
            () => resolveActiveOrganization(memberships, values),
            isForbidden,
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("never selects an organization outside the membership set when the header is absent", () => {
    fc.assert(
      fc.property(membershipSet, (memberships) => {
        const { activeOrganizationId, roles } = resolveActiveOrganization(
          memberships,
          undefined,
        );
        if (activeOrganizationId === undefined) {
          assert.deepEqual(roles, []);
        } else {
          assert.ok(
            memberships.some((m) => m.organizationId === activeOrganizationId),
          );
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("resolver (with StubOrganizationServiceClient) accepts iff member, else rejects with 403 FORBIDDEN", async () => {
    await fc.assert(
      fc.asyncProperty(
        membershipSet.chain((ms) => fc.tuple(fc.constant(ms), requestedId(ms))),
        async ([memberships, header]) => {
          const client = new StubOrganizationServiceClient().setSnapshot(
            "user-1",
            { accountStatus: "ACTIVE", platformRoles: [], memberships },
          );
          const resolver = new OrganizationContextResolver({
            client,
            cacheTtlSeconds: 30,
          });
          const isMember = memberships.some((m) => m.organizationId === header);
          if (isMember) {
            const context = await resolver.resolve("user-1", header);
            assert.equal(context.activeOrganizationId, header);
            assert.deepEqual(context.memberships, memberships);
          } else {
            await assert.rejects(
              resolver.resolve("user-1", header),
              isForbidden,
            );
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
