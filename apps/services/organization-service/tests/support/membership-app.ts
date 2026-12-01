import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { createManageInvitations } from "../../src/modules/organization/application/manage-invitations.ts";
import { createManageMembers } from "../../src/modules/organization/application/manage-members.ts";
import type { OrganizationRole } from "../../src/modules/organization/domain/role-compatibility.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createInvitationsRouter } from "../../src/modules/organization/presentation/routes/invitations.router.ts";
import { createMembersRouter } from "../../src/modules/organization/presentation/routes/members.router.ts";
import { createHarness, type Harness } from "../integration/harness.ts";

// PL-003 task 9.3. Shared setup for the membership and concurrency tests: the real invitation and
// member routers, unit of work and repositories on the local PostGIS container. Policy values are
// test-only configuration (OD-03), not product defaults.

export const HASH_SECRET = "membership-test-secret-0123456789abcdef";
export const FAILED_ATTEMPT_LIMIT = 50;
export const LIFETIME_SECONDS = 3600;

export interface Json {
  error?: { code: string };
  code?: string;
  invitationId?: string;
  status?: string;
  role?: string;
  organizationId?: string;
  membershipId?: string;
  members?: Array<{ membershipId: string; userId: string; role: string }>;
}

export interface MembershipApp {
  readonly h: Harness;
  /** Mutable clock used by the invitation use case. */
  setClock(clock: () => Date): void;
  user(name: string): string;
  call(
    method: string,
    path: string,
    as: string,
    body?: unknown,
  ): Promise<{ status: number; json: Json; raw: string }>;
  /** Organization whose first admin is `admin`, plus extra members. Returns membership ids by user. */
  fixture(
    admin: string,
    others?: Array<[string, OrganizationRole]>,
    type?: "DONOR" | "NGO",
  ): Promise<{ orgId: string; ids: Record<string, string> }>;
  invite(
    orgId: string,
    admin: string,
    role: string,
  ): Promise<{ code: string; invitationId: string }>;
  accept(as: string, code: string): ReturnType<MembershipApp["call"]>;
  count(sql: string, args: unknown[]): Promise<number>;
  close(): Promise<void>;
}

export async function createMembershipApp(): Promise<MembershipApp> {
  const h = await createHarness();
  const provider = await TestAuthProvider.create();
  let clock = (): Date => new Date();
  const manageInvitations = createManageInvitations({
    uow: h.uow,
    policy: {
      invitationLifetimeSeconds: LIFETIME_SECONDS,
      invitationFailedAttemptLimit: FAILED_ATTEMPT_LIMIT,
    },
    hashSecret: HASH_SECRET,
    now: () => clock(),
  });
  const manageMembers = createManageMembers({ uow: h.uow });
  const auth = {
    authProvider: provider,
    accounts: { findForInternal: () => Promise.resolve(null) },
  };
  const memberships = {
    findActiveMembership: (organizationId: string, userId: string) =>
      h.uow.run(async ({ repositories }) => {
        const m = await repositories.memberships.findActiveForInternal(
          organizationId,
          userId,
        );
        const o =
          await repositories.organizations.findByIdForInternal(organizationId);
        return m === null || o === null
          ? null
          : { role: m.role, organizationStatus: o.status };
      }),
  };
  const denialAudit = createDenialAuditRecorder(h.uow);
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createInvitationsRouter({
      auth,
      memberships,
      denialAudit,
      manageInvitations,
    }),
  );
  app.use(
    createMembersRouter({ auth, memberships, denialAudit, manageMembers }),
  );
  app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // Membership events require UUID user ids, so test users are UUIDs keyed by a readable name.
  const users = new Map<string, string>();
  const user = (name: string): string => {
    let id = users.get(name);
    if (id === undefined) {
      id = randomUUID();
      users.set(name, id);
    }
    return id;
  };

  const call: MembershipApp["call"] = async (method, path, as, body) => {
    const token = await provider.issueToken({ sub: as });
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-correlation-id": `corr-${h.tag}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const raw = await response.text();
    return { status: response.status, json: JSON.parse(raw) as Json, raw };
  };

  const count = async (sql: string, args: unknown[]): Promise<number> =>
    (await h.admin.query(sql, args)).rows[0]?.["n"] as number;

  return {
    h,
    setClock: (c) => {
      clock = c;
    },
    user,
    call,
    count,
    async fixture(admin, others = [], type = "DONOR") {
      const orgId = await h.newOrganization(admin, type);
      const ids: Record<string, string> = {};
      for (const [u, role] of others) {
        const m = await h.uow.run(({ repositories }) =>
          repositories.memberships.add(h.scopeFor(orgId, admin), u, role),
        );
        ids[u] = m.id;
      }
      const first = await h.admin.query(
        "SELECT id FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [orgId, admin],
      );
      ids[admin] = first.rows[0]?.["id"] as string;
      return { orgId, ids };
    },
    async invite(orgId, admin, role) {
      const r = await call(
        "POST",
        `/api/v1/organizations/${orgId}/invitations`,
        admin,
        { role },
      );
      if (r.status !== 201) throw new Error(`invite failed: ${r.raw}`);
      return {
        code: r.json.code as string,
        invitationId: r.json.invitationId as string,
      };
    },
    accept: (as, code) =>
      call("POST", "/api/v1/organizations/invitations/accept", as, { code }),
    async close() {
      server.close();
      const actors = [...users.values()];
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
        [h.orgIds],
      );
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
        [actors],
      );
      await h.admin.query(
        "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
        [actors],
      );
      await h.admin.query(
        "DELETE FROM organization.invitation WHERE organization_id = ANY($1::uuid[])",
        [h.orgIds],
      );
      await h.close();
    },
  };
}
