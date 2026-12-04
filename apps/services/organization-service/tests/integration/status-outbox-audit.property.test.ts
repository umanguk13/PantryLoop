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
import fc from "fast-check";
import { createManageCapabilities } from "../../src/modules/organization/application/manage-capabilities.ts";
import { createManageContacts } from "../../src/modules/organization/application/manage-contacts.ts";
import { createManageInvitations } from "../../src/modules/organization/application/manage-invitations.ts";
import { createManageLocations } from "../../src/modules/organization/application/manage-locations.ts";
import { createManageMembers } from "../../src/modules/organization/application/manage-members.ts";
import { createManageOrganizationStatus } from "../../src/modules/organization/application/manage-organization-status.ts";
import { createManageServiceAreas } from "../../src/modules/organization/application/manage-service-areas.ts";
import { createManageStorefrontDesignation } from "../../src/modules/organization/application/manage-storefront-designation.ts";
import { createReadOrganization } from "../../src/modules/organization/application/read-organization.ts";
import { createRegisterOrganization } from "../../src/modules/organization/application/register-organization.ts";
import { createUpdateProfile } from "../../src/modules/organization/application/update-profile.ts";
import { createVerificationWorkflow } from "../../src/modules/organization/application/verification-workflow.ts";
import { createWellFormedCapabilityCatalog } from "../../src/modules/organization/infrastructure/policy/capability-catalog.ts";
import { SharpImageSanitizer } from "../../src/modules/organization/infrastructure/storage/image-sanitizer.ts";
import { InMemoryDocumentStorage } from "../../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import type { TenantMembershipLookup } from "../../src/modules/organization/presentation/middleware/tenant-scope.middleware.ts";
import { createCapabilitiesRouter } from "../../src/modules/organization/presentation/routes/capabilities.router.ts";
import { createContactsRouter } from "../../src/modules/organization/presentation/routes/contacts.router.ts";
import { createInvitationsRouter } from "../../src/modules/organization/presentation/routes/invitations.router.ts";
import { createLocationsRouter } from "../../src/modules/organization/presentation/routes/locations.router.ts";
import { createMembersRouter } from "../../src/modules/organization/presentation/routes/members.router.ts";
import { createOrganizationsRouter } from "../../src/modules/organization/presentation/routes/organizations.router.ts";
import { createServiceAreasRouter } from "../../src/modules/organization/presentation/routes/service-areas.router.ts";
import { createStatusRouter } from "../../src/modules/organization/presentation/routes/status.router.ts";
import { createVerificationRouter } from "../../src/modules/organization/presentation/routes/verification.router.ts";
import { RT_URL, SKIP_REASON, connect, sqlState, type DbClient } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 11.5. Properties 12, 20 and 21 (FR-056, EVT-001, EVT-002, EVT-006, SEC-010, AC-019,
// AC-030, AC-031, FR-110). Real routers, use cases, unit of work and writers on the local PostGIS
// container. Run counts are small on purpose: every run touches the database.

interface Write {
  readonly name: string;
  readonly method: "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: (orgId: string, membershipId: string) => string;
  readonly body?: unknown;
}
const ANY_ID = "99999999-9999-4999-8999-999999999999";
const org = (id: string) => `/api/v1/organizations/${id}`;
// Every member write except leaving (FR-056).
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

const APPEND_ONLY = [
  "audit_event",
  "status_history",
  "membership_history",
  "consent_record",
  "capability_version",
] as const;
const UPDATE_SET: Record<(typeof APPEND_ONLY)[number], string> = {
  audit_event: "outcome = 'x'",
  status_history: "reason = 'x'",
  membership_history: "action = 'x'",
  consent_record: "action = 'x'",
  capability_version: "version = 1",
};

describe(
  "PL-003 11.5 properties (status guard, outbox, audit protection)",
  { skip: SKIP_REASON },
  () => {
    let h: Harness;
    let rt: DbClient;
    let provider: TestAuthProvider;
    let server: Server;
    let base = "";
    let manageStatus: ReturnType<typeof createManageOrganizationStatus>;
    let paId = "";
    // One suspended organization per pre-suspension status, each with an admin and a staff member.
    const fixtures: Record<
      "PENDING" | "VERIFIED",
      { orgId: string; admin: string; staff: string; staffMembershipId: string }
    > = {} as never;

    before(async () => {
      h = await createHarness();
      rt = await connect(RT_URL as string);
      provider = await TestAuthProvider.create();
      paId = `${h.tag}-platform-admin`;
      await h.admin.query(
        "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
        [paId],
      );
      for (const origin of ["PENDING", "VERIFIED"] as const) {
        const admin = `${h.tag}-admin-${origin}`;
        const staff = `${h.tag}-staff-${origin}`;
        const orgId = await h.newOrganization(admin, "NGO");
        await h.admin.query(
          "UPDATE organization.organization SET status = $2 WHERE id = $1",
          [orgId, origin],
        );
        await h.uow.run(({ repositories }) =>
          repositories.memberships.add(
            h.scopeFor(orgId, admin),
            staff,
            "NGO_STAFF",
          ),
        );
        const row = await h.admin.query(
          "SELECT id FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
          [orgId, staff],
        );
        fixtures[origin] = {
          orgId,
          admin,
          staff,
          staffMembershipId: (row.rows[0] as { id: string }).id,
        };
      }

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
      manageStatus = createManageOrganizationStatus({ uow: h.uow });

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
          manageStatus,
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
            hashSecret: "property-test-secret-0123456789abcdef",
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
      await rt?.end();
      if (h !== undefined) {
        await h.admin.query(
          "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
          [h.orgIds],
        );
        await h.admin.query(
          "DELETE FROM organization.platform_role_assignment WHERE user_id = $1",
          [paId],
        );
        await h.close();
      }
    });

    async function call(
      method: string,
      path: string,
      sub: string,
      body?: unknown,
    ): Promise<{ status: number; code: unknown }> {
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
      let code: unknown;
      try {
        code = (JSON.parse(text) as { error?: { code?: unknown } }).error?.code;
      } catch {
        code = undefined;
      }
      return { status: response.status, code };
    }
    const n = async (sql: string, values: unknown[]): Promise<number> =>
      ((await h.admin.query(sql, values)).rows[0] as { n: number }).n;
    const orgState = async (id: string) =>
      (
        await h.admin.query(
          "SELECT status, aggregate_version FROM organization.organization WHERE id = $1",
          [id],
        )
      ).rows[0] as { status: string; aggregate_version: number };
    const outboxFor = (orgId: string) =>
      n(
        "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->>'aggregateId' = $1",
        [orgId],
      );

    // Property 12: Suspended organizations block member writes uniformly
    // **Validates: Requirements FR-056, AC-019**
    test("Property 12: any member write on a suspended organization is rejected and changes nothing", async () => {
      for (const origin of ["PENDING", "VERIFIED"] as const) {
        const f = fixtures[origin];
        await h.admin.query(
          "UPDATE organization.organization SET status = 'SUSPENDED', status_before_suspension = $2 WHERE id = $1",
          [f.orgId, origin],
        );
      }
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<"PENDING" | "VERIFIED">("PENDING", "VERIFIED"),
          fc.constantFrom(...MEMBER_WRITES),
          fc.constantFrom<"admin" | "staff">("admin", "staff"),
          async (origin, write, who) => {
            const f = fixtures[origin];
            const before = await orgState(f.orgId);
            const members = await n(
              "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1",
              [f.orgId],
            );
            const events = await outboxFor(f.orgId);
            const caller = who === "admin" ? f.admin : f.staff;

            const r = await call(
              write.method,
              write.path(f.orgId, f.staffMembershipId),
              caller,
              write.body,
            );
            assert.equal(
              r.status,
              403,
              `${write.name} as ${who} returned ${r.status}`,
            );
            // Admin_Role members always see the suspension code. A staff member may be refused by role first.
            if (who === "admin")
              assert.equal(r.code, "ORGANIZATION_SUSPENDED", write.name);
            else
              assert.ok(
                r.code === "ORGANIZATION_SUSPENDED" || r.code === "FORBIDDEN",
                write.name,
              );

            assert.deepEqual(await orgState(f.orgId), before);
            assert.equal(
              await n(
                "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1",
                [f.orgId],
              ),
              members,
            );
            assert.equal(await outboxFor(f.orgId), events);
          },
        ),
        { numRuns: 25 },
      );
    });

    // Property 20: Outbox events are transactional with the state change
    // **Validates: Requirements EVT-001, EVT-002, EVT-006, AC-031**
    test("Property 20: status changes emit exactly one event with the request correlationId and resulting version; failures emit none", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.constantFrom<"suspend" | "reactivate">("suspend", "reactivate"),
            {
              minLength: 1,
              maxLength: 5,
            },
          ),
          async (actions) => {
            const orgId = await h.newOrganization(
              `${h.tag}-p20-${randomUUID()}`,
              "NGO",
            );
            let status = "PENDING";
            for (const action of actions) {
              const correlationId = randomUUID();
              const before = await orgState(orgId);
              const eventsBefore = await outboxFor(orgId);
              const valid =
                action === "suspend"
                  ? status !== "SUSPENDED"
                  : status === "SUSPENDED";
              const run = manageStatus[action]({
                actorUserId: paId,
                organizationId: orgId,
                reason: "property test",
                correlationId,
              });
              if (!valid) {
                await assert.rejects(run);
                assert.equal(
                  await outboxFor(orgId),
                  eventsBefore,
                  "no event after a rejected change",
                );
                assert.deepEqual(await orgState(orgId), before);
                continue;
              }
              const result = await run;
              status = result.status;
              assert.equal(
                result.aggregateVersion,
                before.aggregate_version + 1,
              );
              assert.equal(
                await outboxFor(orgId),
                eventsBefore + 1,
                "exactly one event per change",
              );
              const evt = await h.admin.query(
                "SELECT event_type, payload FROM organization.outbox WHERE payload->>'aggregateId' = $1 AND payload->>'correlationId' = $2",
                [orgId, correlationId],
              );
              assert.equal(evt.rowCount, 1);
              const row = evt.rows[0] as {
                event_type: string;
                payload: { payload: { aggregateVersion: number } };
              };
              assert.equal(
                row.event_type,
                action === "suspend"
                  ? "OrganizationSuspended"
                  : "OrganizationReactivated",
              );
              assert.equal(
                row.payload.payload.aggregateVersion,
                (await orgState(orgId)).aggregate_version,
              );
              // Property 21, first half: the Audit_Event is written in the same transaction (FR-110).
              const audit = await h.admin.query(
                "SELECT action FROM organization.audit_event WHERE resource = $1 AND correlation_id = $2",
                [`organization:${orgId}`, correlationId],
              );
              assert.deepEqual(
                audit.rows.map((a) => a["action"]),
                [
                  action === "suspend"
                    ? "organization.suspend"
                    : "organization.reactivate",
                ],
              );
            }
          },
        ),
        { numRuns: 6 },
      );
    });

    test("Property 20: events added in a unit of work are all present after commit and all absent after rollback", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 3 }),
          fc.boolean(),
          async (count, commit) => {
            const orgId = randomUUID();
            const events = Array.from({ length: count }, () =>
              h.membershipEvent(orgId),
            );
            const run = h.uow.run(async ({ outbox }) => {
              for (const e of events) await outbox.add(e);
              if (!commit) throw new Error("rollback");
            });
            if (commit) await run;
            else await assert.rejects(run, /rollback/);
            for (const e of events)
              assert.equal(await h.outboxCount(e.eventId), commit ? 1 : 0);
          },
        ),
        { numRuns: 10 },
      );
    });

    // Property 21: Audit and runtime-role write protection hold together
    // **Validates: Requirements FR-110, SEC-010, AC-030**
    test("Property 21: organization_rt cannot UPDATE or DELETE append-only rows (SQLSTATE 42501)", async () => {
      assert.ok(
        (await n(
          "SELECT count(*)::int AS n FROM organization.audit_event",
          [],
        )) > 0,
        "audit_event holds rows from the earlier properties",
      );
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(...APPEND_ONLY),
          fc.constantFrom<"UPDATE" | "DELETE">("UPDATE", "DELETE"),
          fc.constantFrom("true", "false"),
          async (table, op, predicate) => {
            const sql =
              op === "UPDATE"
                ? `UPDATE organization.${table} SET ${UPDATE_SET[table]} WHERE ${predicate}`
                : `DELETE FROM organization.${table} WHERE ${predicate}`;
            const before = await n(
              `SELECT count(*)::int AS n FROM organization.${table}`,
              [],
            );
            assert.equal(await sqlState(rt, sql), "42501", sql);
            assert.equal(
              await n(
                `SELECT count(*)::int AS n FROM organization.${table}`,
                [],
              ),
              before,
            );
          },
        ),
        { numRuns: 20 },
      );
    });
  },
);
