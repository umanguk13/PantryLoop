/**
 * Member management (FR-040 to FR-043, FR-051 to FR-056, PRV-008).
 *
 * `list`, `changeRole`, `remove` and `leave`. Every write runs in one transaction that first locks
 * the organization row (`FOR UPDATE`). Under that lock the use case re-reads the actor's own
 * ACTIVE membership, the target, the organization type and status, and the full ACTIVE member list,
 * so the last-admin check (FR-053) and the suspended check (FR-056) judge current state, not the
 * state seen when the request was authenticated. The Membership change, the `membership_history`
 * row, the Audit_Event and the `MembershipChanged` Outbox event commit or roll back together.
 *
 * A removal or role change takes effect for the next request (FR-054, PRV-008) because the tenant
 * resolver and the snapshot read the ACTIVE membership rows directly, with no cache.
 *
 * `leave` is the one write allowed while the organization is SUSPENDED (FR-056).
 */
import { randomUUID } from "node:crypto";
import { badRequest, forbidden, notFound } from "@pantryloop/backend-common";
import { buildMembershipChanged } from "../../../messaging/events.ts";
import {
  ROLES_BY_ORGANIZATION_TYPE,
  isAdminRole,
  isRoleCompatible,
  wouldLoseLastAdmin,
  type MembershipChange,
  type MembershipView,
  type OrganizationRole,
} from "../domain/role-compatibility.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { MembershipRecord } from "../infrastructure/prisma/membership.repository.ts";
import { lockOrganizationForUpdate } from "../infrastructure/prisma/organization-lock.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type {
  OrganizationUnitOfWork,
  UnitOfWorkContext,
} from "../infrastructure/prisma/unit-of-work.ts";
import {
  lastAdminProtected,
  organizationSuspended,
  roleIncompatible,
} from "../presentation/errors.ts";

export interface MemberView {
  readonly membershipId: string;
  readonly userId: string;
  readonly role: OrganizationRole;
  readonly status: "ACTIVE";
  readonly joinedAt: string;
}

export interface ChangeRoleInput {
  readonly scope: TenantScope;
  readonly membershipId: string;
  /** Raw role from the request. Validated here against the organization type. */
  readonly role: string;
  readonly correlationId: string;
}

export interface RemoveMemberInput {
  readonly scope: TenantScope;
  readonly membershipId: string;
  readonly correlationId: string;
}

export interface LeaveInput {
  readonly scope: TenantScope;
  readonly correlationId: string;
}

export interface RemovalResult {
  readonly membershipId: string;
  readonly userId: string;
  readonly status: "REMOVED";
}

export interface ManageMembersDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

/** Every role a request may name. Anything else is a malformed value, not an incompatible pair. */
const KNOWN_ROLES: ReadonlySet<string> = new Set<string>([
  ...Object.values(ROLES_BY_ORGANIZATION_TYPE).flat(),
  // FR-043: named so it is answered 422 like any other incompatible role, never created.
  "PLATFORM_ADMIN",
]);

function toMemberView(record: MembershipRecord): MemberView {
  return {
    membershipId: record.id,
    userId: record.userId,
    role: record.role,
    status: "ACTIVE",
    joinedAt: record.createdAt.toISOString(),
  };
}

function toViews(records: readonly MembershipRecord[]): MembershipView[] {
  return records.map((m) => ({
    membershipId: m.id,
    status: m.status,
    role: m.role,
  }));
}

export function createManageMembers(deps: ManageMembersDeps) {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;

  /** Everything a write needs, read under the organization row lock. */
  async function lockedContext(
    context: UnitOfWorkContext<OrganizationRepositories>,
    scope: TenantScope,
  ) {
    const org = await lockOrganizationForUpdate(
      context.tx,
      scope.organizationId,
    );
    if (org === null) throw notFound();
    const actor = await context.repositories.memberships.findActiveByUser(
      scope,
      scope.callerUserId,
    );
    // The caller was removed after authentication: answer as for a non-member.
    if (actor === null) throw notFound();
    const members = await context.repositories.memberships.listActive(scope);
    return { org, actor, members };
  }

  function wouldLeaveNoAdmin(
    members: readonly MembershipRecord[],
    change: MembershipChange,
  ): boolean {
    return wouldLoseLastAdmin(toViews(members), change);
  }

  async function record(
    context: UnitOfWorkContext<OrganizationRepositories>,
    scope: TenantScope,
    entry: {
      readonly target: MembershipRecord;
      readonly historyRole: OrganizationRole;
      readonly action: "ROLE_CHANGED" | "REMOVED" | "LEFT";
      readonly auditAction: "membership.role_change" | "membership.remove";
      readonly metadata: Record<string, unknown>;
      readonly correlationId: string;
    },
  ): Promise<void> {
    const { repositories, audit, outbox } = context;
    await repositories.memberships.appendHistory(scope, {
      membershipId: entry.target.id,
      userId: entry.target.userId,
      role: entry.historyRole,
      action: entry.action,
      actorUserId: scope.callerUserId,
    });
    await audit.record({
      actor: scope.callerUserId,
      action: entry.auditAction,
      resource: `membership:${entry.target.id}`,
      outcome: "SUCCESS",
      correlationId: entry.correlationId,
      metadata: {
        organizationId: scope.organizationId,
        targetUserId: entry.target.userId,
        ...entry.metadata,
      },
    });
    await outbox.add(
      buildMembershipChanged(
        {
          eventId: newId(),
          occurredAt: now().toISOString(),
          correlationId: entry.correlationId,
          causationId: null,
        },
        {
          organizationId: scope.organizationId,
          userId: entry.target.userId,
          role: entry.historyRole,
          action: entry.action,
        },
      ),
    );
  }

  /** Members read (route table): any ACTIVE member of the organization. */
  async function list(scope: TenantScope): Promise<readonly MemberView[]> {
    return deps.uow.run(async ({ repositories }) =>
      (await repositories.memberships.listActive(scope)).map(toMemberView),
    );
  }

  async function changeRole(input: ChangeRoleInput): Promise<MemberView> {
    const { scope } = input;
    if (typeof input.role !== "string" || !KNOWN_ROLES.has(input.role)) {
      throw badRequest("The request body is not valid.", {
        issues: [{ field: "role", code: "invalid_enum_value" }],
      });
    }
    return deps.uow.run(async (context) => {
      const { org, actor, members } = await lockedContext(context, scope);
      if (!isAdminRole(actor.role)) throw forbidden();
      if (org.status === "SUSPENDED") throw organizationSuspended();

      const target = members.find((m) => m.id === input.membershipId);
      if (target === undefined) throw notFound();

      // FR-041, FR-043: checked against the organization type read under the lock.
      if (!isRoleCompatible(input.role, org.organizationType)) {
        throw roleIncompatible();
      }
      const newRole = input.role as OrganizationRole;
      // Same role: nothing to change, nothing to record.
      if (target.role === newRole) return toMemberView(target);

      if (
        wouldLeaveNoAdmin(members, {
          kind: "CHANGE_ROLE",
          membershipId: target.id,
          newRole,
        })
      ) {
        throw lastAdminProtected();
      }

      const changed = await context.repositories.memberships.changeRole(
        scope,
        target.id,
        newRole,
      );
      if (!changed) throw notFound();
      await record(context, scope, {
        target,
        historyRole: newRole,
        action: "ROLE_CHANGED",
        auditAction: "membership.role_change",
        metadata: { previousRole: target.role, newRole },
        correlationId: input.correlationId,
      });
      return toMemberView({ ...target, role: newRole });
    });
  }

  async function remove(input: RemoveMemberInput): Promise<RemovalResult> {
    const { scope } = input;
    return deps.uow.run(async (context) => {
      const { org, actor, members } = await lockedContext(context, scope);
      if (!isAdminRole(actor.role)) throw forbidden();
      if (org.status === "SUSPENDED") throw organizationSuspended();

      const target = members.find((m) => m.id === input.membershipId);
      if (target === undefined) throw notFound();

      if (
        wouldLeaveNoAdmin(members, { kind: "REMOVE", membershipId: target.id })
      ) {
        throw lastAdminProtected();
      }
      const removed = await context.repositories.memberships.remove(
        scope,
        target.id,
      );
      if (!removed) throw notFound();
      await record(context, scope, {
        target,
        historyRole: target.role,
        action: "REMOVED",
        auditAction: "membership.remove",
        metadata: { role: target.role },
        correlationId: input.correlationId,
      });
      return {
        membershipId: target.id,
        userId: target.userId,
        status: "REMOVED" as const,
      };
    });
  }

  /** The caller ends their own membership. Allowed in a SUSPENDED organization (FR-056). */
  async function leave(input: LeaveInput): Promise<RemovalResult> {
    const { scope } = input;
    return deps.uow.run(async (context) => {
      const { actor, members } = await lockedContext(context, scope);

      if (
        wouldLeaveNoAdmin(members, { kind: "LEAVE", membershipId: actor.id })
      ) {
        throw lastAdminProtected();
      }
      const removed = await context.repositories.memberships.remove(
        scope,
        actor.id,
      );
      if (!removed) throw notFound();
      await record(context, scope, {
        target: actor,
        historyRole: actor.role,
        action: "LEFT",
        auditAction: "membership.remove",
        metadata: { role: actor.role },
        correlationId: input.correlationId,
      });
      return {
        membershipId: actor.id,
        userId: actor.userId,
        status: "REMOVED" as const,
      };
    });
  }

  return { list, changeRole, remove, leave };
}

export type ManageMembers = ReturnType<typeof createManageMembers>;
