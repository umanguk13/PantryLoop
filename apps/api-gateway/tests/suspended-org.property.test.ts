/**
 * Property 10: Suspended organizations are always blocked (PL-002 task 10.4).
 *
 * **Validates: Requirements 17**
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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

const NUM_RUNS = 100;

type Status = Membership["organizationStatus"];
const STATUSES: readonly Status[] = [
  "PENDING",
  "VERIFIED",
  "REJECTED",
  "SUSPENDED",
];
const status = fc.constantFrom(...STATUSES);
const nonSuspended = fc.constantFrom(
  ...STATUSES.filter((s) => s !== "SUSPENDED"),
);
const role = fc.constantFrom(...PLATFORM_ROLES);

const codeOf = (e: Error | undefined): string | undefined =>
  (e as { code?: string } | undefined)?.code;

const membership = (
  organizationId: string,
  r: PlatformRole,
  organizationStatus: Status,
): Membership => ({
  organizationId,
  organizationType: "DONOR",
  role: r,
  organizationStatus,
});

/** An authenticated, ACTIVE-account caller whose role gate passes, with arbitrary other orgs. */
const scenario = (activeStatus: fc.Arbitrary<Status>) =>
  fc
    .record({
      activeStatus,
      activeRole: role,
      extraActiveRoles: fc.array(role, { maxLength: 2 }),
      others: fc.array(fc.tuple(role, status), { maxLength: 4 }),
      restrictRoles: fc.boolean(),
      requiresActiveOrganization: fc.boolean(),
    })
    .map((s) => {
      const memberships: Membership[] = [
        membership("active", s.activeRole, s.activeStatus),
        ...s.extraActiveRoles.map((r) =>
          membership("active", r, s.activeStatus),
        ),
        ...s.others.map(([r, st], i) => membership(`other-${i}`, r, st)),
      ];
      const organization: OrganizationContext = {
        accountStatus: "ACTIVE",
        platformRoles: [],
        memberships,
        activeOrganizationId: "active",
        roles: [...new Set([s.activeRole, ...s.extraActiveRoles])],
      };
      const policy: RoutePolicy = {
        service: "donation-service",
        // PUBLIC entries skip every identity-based check (A1.D4), so the property uses protected modes.
        requiresAuth: true,
        // When restricted, the policy lists the caller's own role so the role gate passes.
        ...(s.restrictRoles ? { allowedRoles: [s.activeRole] } : {}),
        requiresActiveOrganization: s.requiresActiveOrganization,
      };
      return { policy, organization };
    });

describe("Property 10: suspended organizations are always blocked", () => {
  it("SUSPENDED active organization is rejected 403 ORGANIZATION_SUSPENDED", () => {
    fc.assert(
      fc.property(scenario(fc.constant<Status>("SUSPENDED")), (s) => {
        const result = evaluateAuthorization({
          entry: entryOf(s.policy),
          method: "POST",
          hasIdentity: true,
          organization: s.organization,
        });
        assert.equal(codeOf(result), "ORGANIZATION_SUSPENDED");
        assert.equal((result as { status?: number }).status, 403);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("any other active-organization status never yields ORGANIZATION_SUSPENDED", () => {
    fc.assert(
      fc.property(scenario(nonSuspended), (s) => {
        const result = evaluateAuthorization({
          entry: entryOf(s.policy),
          method: "POST",
          hasIdentity: true,
          organization: s.organization,
        });
        assert.notEqual(codeOf(result), "ORGANIZATION_SUSPENDED");
        // Role gate passes and the org is present, so the request is allowed.
        assert.equal(result, undefined);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("suspension of a non-active organization never yields ORGANIZATION_SUSPENDED", () => {
    fc.assert(
      fc.property(scenario(nonSuspended), fc.boolean(), (s, dropActive) => {
        const organization: OrganizationContext = {
          ...s.organization,
          memberships: [
            ...s.organization.memberships,
            membership("other-suspended", "DONOR_ADMIN", "SUSPENDED"),
          ],
          ...(dropActive ? { activeOrganizationId: undefined, roles: [] } : {}),
        };
        const openPolicy: RoutePolicy = {
          service: s.policy.service,
          requiresAuth: s.policy.requiresAuth,
          requiresActiveOrganization:
            s.policy.requiresActiveOrganization === true,
        };
        const result = evaluateAuthorization({
          entry: entryOf(openPolicy),
          method: "POST",
          hasIdentity: true,
          organization,
        });
        assert.notEqual(codeOf(result), "ORGANIZATION_SUSPENDED");
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("createApp: a suspended active organization is 403 ORGANIZATION_SUSPENDED, others are not", async () => {
    const config = loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "api-gateway",
      PORT: "3000",
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
    });
    const { logger, metrics } = createObservability(config);
    const authProvider = await TestAuthProvider.create();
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
      await fc.assert(
        fc.asyncProperty(status, async (orgStatus) => {
          // A unique user per run avoids the membership snapshot cache.
          const userId = randomUUID();
          client.setSnapshot(userId, {
            accountStatus: "ACTIVE",
            platformRoles: [],
            memberships: [membership("org-1", "DONOR_ADMIN", orgStatus)],
          });
          const token = await authProvider.issueToken({ sub: userId });
          const res = await fetch(url, {
            headers: { authorization: `Bearer ${token}` },
          });
          const body = (await res.json()) as { error: { code: string } };
          if (orgStatus === "SUSPENDED") {
            assert.equal(res.status, 403);
            assert.equal(body.error.code, "ORGANIZATION_SUSPENDED");
          } else {
            assert.notEqual(body.error.code, "ORGANIZATION_SUSPENDED");
          }
        }),
        { numRuns: NUM_RUNS },
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
