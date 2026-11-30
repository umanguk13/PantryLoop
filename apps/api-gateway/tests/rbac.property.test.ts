/**
 * Property 9: RBAC decisions match the declared policy (PL-002 task 10.3; A6, A21).
 *
 * **Validates: Requirements 15, 16, 31**
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import fc from "fast-check";
import { createApp } from "../src/app.ts";
import type { OrganizationContext } from "../src/authorization/organization-context.ts";
import type { RoutePolicy } from "../src/authorization/route-policy.ts";
import {
  PLATFORM_ROLES,
  StubOrganizationServiceClient,
} from "../src/clients/organization-service-client.ts";
import type {
  Membership,
  PlatformRole,
} from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { evaluateAuthorization } from "../src/middleware/authz.ts";
import { createObservability } from "../src/observability/observability.ts";
import { entryOf } from "./policy-entry.ts";

const NUM_RUNS = 200;

const roleArb = fc.constantFrom(...PLATFORM_ROLES);
const accountStatusArb = fc.constantFrom(
  "ACTIVE" as const,
  "DISABLED" as const,
);
/** Non-suspended statuses: organization suspension is a separate, later gate (R17). */
const orgStatusArb = fc.constantFrom(
  "PENDING" as const,
  "VERIFIED" as const,
  "REJECTED" as const,
);

const allowedRolesArb = fc.uniqueArray(roleArb, { minLength: 1, maxLength: 7 });

/** Caller holding the given roles (possibly none) in an active organization. */
const contextOf = (
  accountStatus: OrganizationContext["accountStatus"],
  roles: readonly PlatformRole[],
  organizationStatus: Membership["organizationStatus"],
): OrganizationContext => ({
  accountStatus,
  memberships: roles.map((role) => ({
    organizationId: "org-1",
    organizationType: "DONOR",
    role,
    organizationStatus,
  })),
  activeOrganizationId: roles.length === 0 ? undefined : "org-1",
  roles,
  platformRoles: [],
});

const code = (e: Error | undefined): string | undefined =>
  (e as { code?: string } | undefined)?.code;

describe("Property 9: RBAC decisions match the declared policy", () => {
  it("permits iff the account is ACTIVE and a held role is in allowedRoles", () => {
    fc.assert(
      fc.property(
        accountStatusArb,
        fc.uniqueArray(roleArb, { maxLength: 2 }),
        allowedRolesArb,
        orgStatusArb,
        fc.boolean(),
        (
          accountStatus,
          held,
          allowed,
          orgStatus,
          requiresActiveOrganization,
        ) => {
          const policy: RoutePolicy = {
            service: "donation-service",
            requiresAuth: true,
            allowedRoles: allowed,
            requiresActiveOrganization,
          };
          const result = evaluateAuthorization({
            entry: entryOf(policy),
            method: "GET",
            hasIdentity: true,
            organization: contextOf(accountStatus, held, orgStatus),
          });
          const permitted =
            accountStatus === "ACTIVE" && held.some((r) => allowed.includes(r));
          if (permitted) {
            assert.equal(result, undefined);
          } else {
            assert.equal(code(result), "FORBIDDEN");
            assert.equal((result as { status?: number }).status, 403);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("a disabled account is refused even on routes without a role restriction", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.uniqueArray(roleArb, { maxLength: 2 }),
        (hasIdentity, held) => {
          // PUBLIC entries skip the account check (A1.D4 step 0), so they are not part of this property.
          const result = evaluateAuthorization({
            entry: entryOf({ requiresAuth: true }),
            method: "GET",
            hasIdentity,
            organization: contextOf("DISABLED", held, "VERIFIED"),
          });
          assert.equal(code(result), "FORBIDDEN");
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("a route without allowedRoles admits any authenticated active caller", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(roleArb, { maxLength: 2 }),
        orgStatusArb,
        (held, orgStatus) => {
          const result = evaluateAuthorization({
            entry: entryOf({ requiresAuth: true }),
            method: "GET",
            hasIdentity: true,
            organization: contextOf("ACTIVE", held, orgStatus),
          });
          assert.equal(result, undefined);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("createApp: /api/v1/donations is permitted only for ACTIVE accounts with a listed role", async () => {
    const config = loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "api-gateway",
      PORT: "3000",
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
    });
    const { logger, metrics } = createObservability(config);
    const authProvider = await TestAuthProvider.create();
    const userId = "00000000-0000-4000-8000-0000000000cc";
    const token = await authProvider.issueToken({ sub: userId });
    const client = new StubOrganizationServiceClient();
    const app = createApp({
      config,
      logger,
      metrics,
      checks: [],
      isShuttingDown: () => false,
      authProvider,
      organizationServiceClient: client,
    });
    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    try {
      const { port } = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${port}/api/v1/donations`;
      // RT-10 (A1.4) lists donor, NGO and platform admin roles for /api/v1/donations.
      const allowed: readonly PlatformRole[] = [
        "PLATFORM_ADMIN",
        "DONOR_ADMIN",
        "DONOR_STAFF",
        "NGO_ADMIN",
        "NGO_STAFF",
      ];
      for (const accountStatus of ["ACTIVE", "DISABLED"] as const) {
        for (const role of PLATFORM_ROLES) {
          client.setSnapshot(userId, {
            accountStatus,
            platformRoles: [],
            memberships: [
              {
                organizationId: "org-1",
                organizationType: "DONOR",
                role,
                organizationStatus: "VERIFIED",
              },
            ],
          });
          const res = await fetch(url, {
            headers: { authorization: `Bearer ${token}` },
          });
          await res.arrayBuffer();
          const roleAllowed = allowed.includes(role);
          if (accountStatus === "ACTIVE" && roleAllowed) {
            // Passes authz and reaches the proxy, which has no downstream URL in tests.
            assert.equal(res.status, 503, `${accountStatus}/${role}`);
          } else {
            assert.equal(res.status, 403, `${accountStatus}/${role}`);
          }
        }
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
