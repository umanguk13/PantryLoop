/**
 * Property 6: `/api/v1/me` reflects the verified identity and membership snapshot exactly
 * (PL-002 task 9.2).
 *
 * **Validates: Requirements 11**
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import fc from "fast-check";
import { OrganizationContextResolver } from "../src/authorization/organization-context.ts";
import {
  PLATFORM_ROLES,
  StubOrganizationServiceClient,
} from "../src/clients/organization-service-client.ts";
import type { Membership } from "../src/clients/organization-service-client.ts";
import { authn } from "../src/middleware/authn.ts";
import { requestContext } from "../src/middleware/request-context.ts";
import { meRoutes } from "../src/routes/me.ts";

const NUM_RUNS = 100;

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

/** Zero, one or many memberships, unique by organization id, in arbitrary order. */
const membershipSet = fc.uniqueArray(orgId, { maxLength: 8 }).chain((ids) =>
  fc
    .tuple(...ids.map((id) => membershipFor(id)))
    // fc.record can yield null-prototype objects. Copy to plain objects for deepStrictEqual.
    .map((m) => (m as Membership[]).map((x) => ({ ...x }))),
);

const userSub = fc.stringMatching(/^user-[a-z0-9]{1,12}$/);

describe("Property 6: /api/v1/me reflects the verified identity and membership snapshot exactly", () => {
  let provider: TestAuthProvider;
  let client: StubOrganizationServiceClient;
  let server: Server;
  let base = "";

  before(async () => {
    provider = await TestAuthProvider.create();
    client = new StubOrganizationServiceClient();
    const resolver = new OrganizationContextResolver({
      client,
      cacheTtlSeconds: 0,
    });
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(express.json());
    app.use(authn(provider));
    app.use(requestContext({ resolver }));
    app.use("/api/v1/me", meRoutes());
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(() => {
    server.close();
  });

  it("returns exactly the verified userId and the snapshot memberships, none added or dropped", async () => {
    await fc.assert(
      fc.asyncProperty(userSub, membershipSet, async (sub, memberships) => {
        if (memberships.length === 0) {
          client.setNoMemberships(sub);
        } else {
          client.setSnapshot(sub, {
            accountStatus: "ACTIVE",
            platformRoles: [],
            memberships,
          });
        }
        const token = await provider.issueToken({ sub });
        const response = await fetch(`${base}/api/v1/me`, {
          headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(response.status, 200);
        const body = (await response.json()) as {
          userId: string;
          memberships: Membership[];
          activeOrganizationId: string | null;
        };
        assert.equal(body.userId, sub);
        assert.equal(body.memberships.length, memberships.length);
        assert.deepEqual(body.memberships, memberships);
        const returnedIds = new Set(
          body.memberships.map((m) => m.organizationId),
        );
        assert.deepEqual(
          returnedIds,
          new Set(memberships.map((m) => m.organizationId)),
        );
        // A lone membership is the implicit active organization. Otherwise none is chosen.
        assert.equal(
          body.activeOrganizationId,
          memberships.length === 1 ? memberships[0]?.organizationId : null,
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
