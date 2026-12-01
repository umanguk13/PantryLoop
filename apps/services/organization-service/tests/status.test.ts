import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { createManageCapabilities } from "../src/modules/organization/application/manage-capabilities.ts";
import { createManageContacts } from "../src/modules/organization/application/manage-contacts.ts";
import { createManageInvitations } from "../src/modules/organization/application/manage-invitations.ts";
import { createManageLocations } from "../src/modules/organization/application/manage-locations.ts";
import { createManageMembers } from "../src/modules/organization/application/manage-members.ts";
import { createManageOrganizationStatus } from "../src/modules/organization/application/manage-organization-status.ts";
import { createManageServiceAreas } from "../src/modules/organization/application/manage-service-areas.ts";
import { createManageStorefrontDesignation } from "../src/modules/organization/application/manage-storefront-designation.ts";
import { createReadOrganization } from "../src/modules/organization/application/read-organization.ts";
import { createRegisterOrganization } from "../src/modules/organization/application/register-organization.ts";
import { createUpdateProfile } from "../src/modules/organization/application/update-profile.ts";
import { createVerificationWorkflow } from "../src/modules/organization/application/verification-workflow.ts";
import { createWellFormedCapabilityCatalog } from "../src/modules/organization/infrastructure/policy/capability-catalog.ts";
import { SharpImageSanitizer } from "../src/modules/organization/infrastructure/storage/image-sanitizer.ts";
import { InMemoryDocumentStorage } from "../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { createDenialAuditRecorder } from "../src/modules/organization/presentation/middleware/denial-audit.ts";
import type { TenantMembershipLookup } from "../src/modules/organization/presentation/middleware/tenant-scope.middleware.ts";
import { createCapabilitiesRouter } from "../src/modules/organization/presentation/routes/capabilities.router.ts";
import { createContactsRouter } from "../src/modules/organization/presentation/routes/contacts.router.ts";
import { createInvitationsRouter } from "../src/modules/organization/presentation/routes/invitations.router.ts";
import { createLocationsRouter } from "../src/modules/organization/presentation/routes/locations.router.ts";
import { createMembersRouter } from "../src/modules/organization/presentation/routes/members.router.ts";
import { createOrganizationsRouter } from "../src/modules/organization/presentation/routes/organizations.router.ts";
import { createServiceAreasRouter } from "../src/modules/organization/presentation/routes/service-areas.router.ts";
import { createStatusRouter } from "../src/modules/organization/presentation/routes/status.router.ts";
import { createVerificationRouter } from "../src/modules/organization/presentation/routes/verification.router.ts";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";

// PL-003 task 11.4 (status part). AC-018, AC-019, FR-056, FR-083 to FR-086.
// Real routers, use cases, unit of work, repositories, audit and outbox writers on the local
// PostGIS container. Requires ORGANIZATION_DATABASE_URL and ORGANIZATION_MIGRATION_DATABASE_URL.

interface Write {
  readonly name: string;
  readonly method: "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: (orgId: string, membershipId: string) => string;
  readonly body?: unknown;
}

const ANY_ID = "99999999-9999-4999-8999-999999999999";
const org = (id: string) => `/api/v1/organizations/${id}`;

// Every route that mutates organization data for a member. `leave` is the one allowed exception.
const MEMBER_WRITES: readonly Write[] = [
  {
    name: "profile update",
    method: "PATCH",
    path: (o) => `${org(o)}/profile`,
    body: { displayName: "New name" },
  },
  {
    name: "contact create",
    method: "POST",
    path: (o) => `${org(o)}/contacts`,
    body: {},
  },
  {
    name: "contact update",
    method: "PATCH",
    path: (o) => `${org(o)}/contacts/${ANY_ID}`,
    body: {},
  },
  {
    name: "contact delete",
    method: "DELETE",
    path: (o) => `${org(o)}/contacts/${ANY_ID}`,
  },
  {
    name: "location create",
    method: "POST",
    path: (o) => `${org(o)}/locations`,
    body: {},
  },
  {
    name: "location update",
    method: "PUT",
    path: (o) => `${org(o)}/locations/${ANY_ID}`,
    body: {},
  },
  {
    name: "storefront grant",
    method: "PUT",
    path: (o) => `${org(o)}/locations/${ANY_ID}/storefront-designation`,
    body: {},
  },
  {
    name: "storefront revoke",
    method: "DELETE",
    path: (o) => `${org(o)}/locations/${ANY_ID}/storefront-designation`,
  },
  {
    name: "service area create",
    method: "POST",
    path: (o) => `${org(o)}/service-areas`,
    body: {},
  },
  {
    name: "service area replace",
    method: "PUT",
    path: (o) => `${org(o)}/service-areas/${ANY_ID}`,
    body: {},
  },
  {
    name: "service area delete",
    method: "DELETE",
    path: (o) => `${org(o)}/service-areas/${ANY_ID}`,
  },
  {
    name: "capabilities replace",
    method: "PUT",
    path: (o) => `${org(o)}/capabilities`,
    body: {},
  },
  {
    name: "invitation create",
    method: "POST",
    path: (o) => `${org(o)}/invitations`,
    body: { role: "NGO_STAFF" },
  },
  {
    name: "invitation revoke",
    method: "DELETE",
    path: (o) => `${org(o)}/invitations/${ANY_ID}`,
  },
  {
    name: "member role change",
    method: "PATCH",
    path: (o, m) => `${org(o)}/members/${m}`,
    body: { role: "NGO_ADMIN" },
  },
  {
    name: "member remove",
    method: "DELETE",
    path: (o, m) => `${org(o)}/members/${m}`,
  },
  {
    name: "verification case open",
    method: "POST",
    path: (o) => `${org(o)}/verification-cases`,
    body: {},
  },
  {
    name: "verification document upload",
    method: "POST",
    path: (o) => `${org(o)}/verification-cases/${ANY_ID}/documents`,
  },
  {
    name: "verification document delete",
    method: "DELETE",
    path: (o) => `${org(o)}/verification-cases/${ANY_ID}/documents/${ANY_ID}`,
  },
];

describe(
  "organization status control (suspend, reactivate, write guard)",
  { skip: SKIP_REASON },
  () => {
    let h: Harness;
    let provider: TestAuthProvider;
    let server: Server;
    let base = "";
    let ngoOrg = "";
    let staffMembershipId = "";
    const platformAdmin = randomUUID();
    const ngoAdmin = randomUUID();
    const ngoStaff = randomUUID();
    const users = [platformAdmin, ngoAdmin, ngoStaff];

    before(async () => {
      h = await createHarness();
      provider = await TestAuthProvider.create();
      await h.admin.query(
        "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
        [platformAdmin],
      );
      ngoOrg = await h.newOrganization(ngoAdmin, "NGO");
      await h.admin.query(
        "UPDATE organization.organization SET status = 'VERIFIED' WHERE id = $1",
        [ngoOrg],
      );
      await h.uow.run(({ repositories }) =>
        repositories.memberships.add(
          h.scopeFor(ngoOrg, ngoAdmin),
          ngoStaff,
          "NGO_STAFF",
        ),
      );
      const row = await h.admin.query(
        "SELECT id FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [ngoOrg, ngoStaff],
      );
      staffMembershipId = (row.rows[0] as { id: string }).id;

      const auth = {
        authProvider: provider,
        accounts: {
          findForInternal: (userId: string) =>
            h.uow.run(({ repositories }) =>
              repositories.accountStatus.findForInternal(userId),
            ),
        },
      };
      const memberships: TenantMembershipLookup = {
        findActiveMembership: (organizationId, userId) =>
          h.uow.run(async ({ repositories }) => {
            const member = await repositories.memberships.findActiveForInternal(
              organizationId,
              userId,
            );
            if (member === null) return null;
            const found =
              await repositories.organizations.findByIdForInternal(
                organizationId,
              );
            return found === null
              ? null
              : { role: member.role, organizationStatus: found.status };
          }),
      };
      const denialAudit = createDenialAuditRecorder(h.uow);
      const policy = () => ({});

      const app = express();
      app.use(correlationIdMiddleware());
      app.use(
        createStatusRouter({
          auth,
          platformRoles: {
            isPlatformAdminForInternal: (userId: string) =>
              h.uow.run(({ repositories }) =>
                repositories.platformRoles.isPlatformAdminForInternal(userId),
              ),
          },
          memberships,
          denialAudit,
          manageStatus: createManageOrganizationStatus({ uow: h.uow }),
        }),
      );
      app.use(
        createOrganizationsRouter({
          auth,
          registerOrganization: createRegisterOrganization({ uow: h.uow }),
          readOrganization: createReadOrganization({ uow: h.uow }),
          updateProfile: createUpdateProfile({ uow: h.uow }),
          tenant: { memberships, denialAudit },
        }),
      );
      app.use(
        createContactsRouter({
          auth,
          memberships,
          denialAudit,
          manageContacts: createManageContacts({ uow: h.uow }),
        }),
      );
      app.use(
        createLocationsRouter({
          auth,
          memberships,
          denialAudit,
          manageLocations: createManageLocations({ uow: h.uow, policy }),
          manageStorefront: createManageStorefrontDesignation({
            uow: h.uow,
            policy,
          }),
        }),
      );
      app.use(
        createServiceAreasRouter({
          auth,
          memberships,
          denialAudit,
          manageServiceAreas: createManageServiceAreas({ uow: h.uow, policy }),
        }),
      );
      app.use(
        createCapabilitiesRouter({
          auth,
          memberships,
          denialAudit,
          manageCapabilities: createManageCapabilities({
            uow: h.uow,
            catalog: createWellFormedCapabilityCatalog(),
          }),
        }),
      );
      app.use(
        createInvitationsRouter({
          auth,
          memberships,
          denialAudit,
          manageInvitations: createManageInvitations({
            uow: h.uow,
            policy: {
              invitationLifetimeSeconds: 3600,
              invitationFailedAttemptLimit: 3,
            },
            hashSecret: "status-test-secret-0123456789abcdef",
          }),
        }),
      );
      app.use(
        createMembersRouter({
          auth,
          memberships,
          denialAudit,
          manageMembers: createManageMembers({ uow: h.uow }),
        }),
      );
      app.use(
        createVerificationRouter({
          auth,
          memberships,
          denialAudit,
          verification: createVerificationWorkflow({
            uow: h.uow,
            storage: new InMemoryDocumentStorage(),
            sanitizer: new SharpImageSanitizer(),
            policy,
          }),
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
          "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
          [h.orgIds],
        );
        await h.admin.query(
          "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
          [users],
        );
        await h.admin.query(
          "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
          [users],
        );
        await h.admin.query(
          "DELETE FROM organization.platform_role_assignment WHERE user_id = ANY($1::text[])",
          [users],
        );
        await h.close();
      }
    });

    async function call(
      method: string,
      path: string,
      sub: string,
      body?: unknown,
    ): Promise<{ status: number; json: Record<string, unknown> }> {
      const token = await provider.issueToken({ sub });
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let json: Record<string, unknown> = {};
      try {
        json =
          text.length === 0
            ? {}
            : (JSON.parse(text) as Record<string, unknown>);
      } catch {
        // non-JSON body
      }
      return { status: response.status, json };
    }
    const code = (r: { json: Record<string, unknown> }): unknown =>
      (r.json["error"] as { code?: unknown } | undefined)?.code;
    const orgRow = async () =>
      (
        await h.admin.query(
          "SELECT status, status_before_suspension, aggregate_version FROM organization.organization WHERE id = $1",
          [ngoOrg],
        )
      ).rows[0] as {
        status: string;
        status_before_suspension: string | null;
        aggregate_version: number;
      };
    const count = async (sql: string, values: unknown[]): Promise<number> =>
      ((await h.admin.query(sql, values)).rows[0] as { n: number }).n;
    const historyRows = () =>
      count(
        "SELECT count(*)::int AS n FROM organization.status_history WHERE organization_id = $1",
        [ngoOrg],
      );
    const eventRows = (type: string) =>
      count(
        "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->>'aggregateId' = $1 AND event_type = $2",
        [ngoOrg, type],
      );
    const memberCount = () =>
      count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1",
        [ngoOrg],
      );

    test("AC-018 and AC-019: suspend then reactivate ends in the original status with two history rows and two events", async () => {
      const start = await orgRow();
      assert.equal(start.status, "VERIFIED");

      const suspended = await call(
        "POST",
        `${org(ngoOrg)}/suspend`,
        platformAdmin,
        { reason: "abuse report" },
      );
      assert.equal(suspended.status, 200);
      assert.equal(suspended.json["status"], "SUSPENDED");
      const mid = await orgRow();
      assert.equal(mid.status, "SUSPENDED");
      assert.equal(mid.status_before_suspension, "VERIFIED");
      assert.equal(await historyRows(), 1);

      const reactivated = await call(
        "POST",
        `${org(ngoOrg)}/reactivate`,
        platformAdmin,
        { reason: "appeal accepted" },
      );
      assert.equal(reactivated.status, 200);
      assert.equal(reactivated.json["status"], "VERIFIED");

      const end = await orgRow();
      assert.equal(end.status, "VERIFIED");
      assert.equal(end.status_before_suspension, null);
      assert.equal(end.aggregate_version, start.aggregate_version + 2);
      assert.equal(await historyRows(), 2);
      assert.equal(await eventRows("OrganizationSuspended"), 1);
      assert.equal(await eventRows("OrganizationReactivated"), 1);

      const hist = await h.admin.query(
        "SELECT from_status, to_status FROM organization.status_history WHERE organization_id = $1 ORDER BY occurred_at",
        [ngoOrg],
      );
      assert.deepEqual(hist.rows, [
        { from_status: "VERIFIED", to_status: "SUSPENDED" },
        { from_status: "SUSPENDED", to_status: "VERIFIED" },
      ]);
    });

    test("FR-056: every member write returns 403 ORGANIZATION_SUSPENDED while suspended and changes nothing", async () => {
      assert.equal(
        (
          await call("POST", `${org(ngoOrg)}/suspend`, platformAdmin, {
            reason: "abuse report",
          })
        ).status,
        200,
      );
      const before = await orgRow();
      const members = await memberCount();
      const events = await count(
        "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->>'aggregateId' = $1",
        [ngoOrg],
      );

      for (const write of MEMBER_WRITES) {
        const r = await call(
          write.method,
          write.path(ngoOrg, staffMembershipId),
          ngoAdmin,
          write.body,
        );
        assert.equal(r.status, 403, `${write.name} returned ${r.status}`);
        assert.equal(code(r), "ORGANIZATION_SUSPENDED", write.name);
      }

      assert.deepEqual(await orgRow(), before);
      assert.equal(await memberCount(), members);
      assert.equal(
        await count(
          "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->>'aggregateId' = $1",
          [ngoOrg],
        ),
        events,
      );
    });

    test("while suspended, reads stay open and a member may still leave (FR-056)", async () => {
      assert.equal(
        (await call("GET", `${org(ngoOrg)}/members`, ngoAdmin)).status,
        200,
      );
      assert.equal((await call("GET", org(ngoOrg), ngoStaff)).status, 200);
      const leave = await call(
        "POST",
        `${org(ngoOrg)}/members/me/leave`,
        ngoStaff,
      );
      assert.equal(leave.status, 200);
    });

    test("a non-admin member of a suspended organization still gets plain 403 FORBIDDEN, not a status leak", async () => {
      const staffAgain = randomUUID();
      users.push(staffAgain);
      // Pre-reactivation: the staff user from the previous test already left; add a fresh member directly.
      await h.admin.query(
        "UPDATE organization.organization SET status = 'VERIFIED' WHERE id = $1",
        [ngoOrg],
      );
      await h.uow.run(({ repositories }) =>
        repositories.memberships.add(
          h.scopeFor(ngoOrg, ngoAdmin),
          staffAgain,
          "NGO_STAFF",
        ),
      );
      await h.admin.query(
        "UPDATE organization.organization SET status = 'SUSPENDED', status_before_suspension = 'VERIFIED' WHERE id = $1",
        [ngoOrg],
      );
      const r = await call("PATCH", `${org(ngoOrg)}/profile`, staffAgain, {
        displayName: "x",
      });
      assert.equal(r.status, 403);
      assert.equal(code(r), "FORBIDDEN");
    });

    test("after reactivation member writes work again", async () => {
      const r = await call("POST", `${org(ngoOrg)}/reactivate`, platformAdmin, {
        reason: "appeal accepted",
      });
      assert.equal(r.status, 200);
      assert.equal((await orgRow()).status, "VERIFIED");
      const update = await call("PATCH", `${org(ngoOrg)}/profile`, ngoAdmin, {
        expectedVersion: (await orgRow()).aggregate_version,
        displayName: "Renamed",
      });
      assert.equal(update.status, 200);
    });
  },
);
