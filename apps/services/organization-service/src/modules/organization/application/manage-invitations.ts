/**
 * Invitations (FR-044 to FR-050, SEC-006, SEC-007).
 *
 * `create` returns the Invitation_Code once; only its keyed hash (HMAC-SHA256 with
 * INVITATION_CODE_HASH_SECRET) is stored and no read path returns a code. `list` and `revoke` are
 * tenant scoped. `accept` is a self-service write: the acceptor is not a member yet.
 *
 * Policy (OD-03): lifetime and failed-attempt limit have no defaults. When a value (or the hash
 * secret) is missing the operation throws POLICY_NOT_CONFIGURED before it reads or writes anything.
 *
 * Accept runs in one transaction. Under the invitation row lock and then the organization row lock
 * it re-reads status, expiry, organization type and status, so two concurrent acceptances of one
 * code create at most one Membership. Every failure cause (unknown, malformed, expired, revoked,
 * used) takes the same path and answers INVITATION_INVALID. A failed attempt is recorded as an
 * `invitation.accept` audit event with outcome FAILURE in a transaction that commits, and the user's
 * failures inside the window of one invitation lifetime are counted against the configured limit
 * (RATE_LIMITED). A user who is already a member (MEMBERSHIP_ALREADY_EXISTS) or a suspended
 * organization rolls the transaction back, leaving the invitation unused.
 */
import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  badRequest,
  forbidden,
  notFound,
  rateLimited,
} from "@pantryloop/backend-common";
import { buildMembershipChanged } from "../../../messaging/events.ts";
import type { InvitationStatus } from "../domain/invitation-status.ts";
import {
  ROLES_BY_ORGANIZATION_TYPE,
  isAdminRole,
  isRoleCompatible,
  type OrganizationRole,
} from "../domain/role-compatibility.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { OrganizationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { InvitationRecord } from "../infrastructure/prisma/invitation.repository.ts";
import { lockOrganizationForUpdate } from "../infrastructure/prisma/organization-lock.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import { isUniqueViolation } from "../infrastructure/prisma/repository-support.ts";
import type {
  OrganizationUnitOfWork,
  UnitOfWorkContext,
} from "../infrastructure/prisma/unit-of-work.ts";
import {
  invalidStateTransition,
  invitationInvalid,
  membershipAlreadyExists,
  organizationSuspended,
  policyNotConfigured,
  roleIncompatible,
} from "../presentation/errors.ts";

export interface InvitationView {
  readonly invitationId: string;
  readonly role: OrganizationRole;
  readonly status: InvitationStatus;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly createdByUserId: string;
}

/** The only response that ever carries the plaintext code. */
export interface CreatedInvitationView extends InvitationView {
  readonly code: string;
}

export interface AcceptedInvitationView {
  readonly organizationId: string;
  readonly membershipId: string;
  readonly role: OrganizationRole;
}

export interface CreateInvitationInput {
  readonly scope: TenantScope;
  /** Raw role from the request. Validated against the organization type. */
  readonly role: string;
  readonly correlationId: string;
}

export interface RevokeInvitationInput {
  readonly scope: TenantScope;
  readonly invitationId: string;
  readonly correlationId: string;
}

export interface AcceptInvitationInput {
  readonly userId: string;
  readonly code: string;
  readonly correlationId: string;
}

export interface ManageInvitationsDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  readonly policy: OrganizationPolicyConfig;
  /** INVITATION_CODE_HASH_SECRET. Unset means POLICY_NOT_CONFIGURED, never a fallback key. */
  readonly hashSecret: string | undefined;
  readonly now?: () => Date;
  readonly newId?: () => string;
  /** Test seam. Default: 24 random bytes as base64url. */
  readonly generateCode?: () => string;
}

const KNOWN_ROLES: ReadonlySet<string> = new Set<string>([
  ...Object.values(ROLES_BY_ORGANIZATION_TYPE).flat(),
  "PLATFORM_ADMIN",
]);

const CODE_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

function positiveNumber(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

export function hashInvitationCode(secret: string, code: string): string {
  return createHmac("sha256", secret).update(code, "utf8").digest("hex");
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createManageInvitations(deps: ManageInvitationsDeps) {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;
  const generateCode =
    deps.generateCode ?? ((): string => randomBytes(24).toString("base64url"));

  function secretOrThrow(): string {
    if (deps.hashSecret === undefined || deps.hashSecret.length === 0) {
      throw policyNotConfigured();
    }
    return deps.hashSecret;
  }

  function lifetimeSecondsOrThrow(): number {
    const seconds = positiveNumber(deps.policy.invitationLifetimeSeconds);
    if (seconds === undefined) throw policyNotConfigured();
    return seconds;
  }

  function toView(record: InvitationRecord): InvitationView {
    // A PENDING invitation past its expiry is reported EXPIRED even before a sweep stores it.
    const status: InvitationStatus =
      record.status === "PENDING" && record.expiresAt <= now()
        ? "EXPIRED"
        : record.status;
    return {
      invitationId: record.id,
      role: record.role,
      status,
      expiresAt: record.expiresAt.toISOString(),
      createdAt: record.createdAt.toISOString(),
      createdByUserId: record.createdByUserId,
    };
  }

  /** Locks the organization row, then re-reads the caller's own ACTIVE membership under it. */
  async function lockedAdminContext(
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
    if (actor === null) throw notFound();
    if (!isAdminRole(actor.role)) throw forbidden();
    if (org.status === "SUSPENDED") throw organizationSuspended();
    return { org, actor };
  }

  async function create(
    input: CreateInvitationInput,
  ): Promise<CreatedInvitationView> {
    const { scope } = input;
    // Policy first: no read, no write when a value is unset (FR-045, AC-023).
    const lifetimeSeconds = lifetimeSecondsOrThrow();
    const secret = secretOrThrow();
    if (typeof input.role !== "string" || !KNOWN_ROLES.has(input.role)) {
      throw badRequest("The request body is not valid.", {
        issues: [{ field: "role", code: "invalid_enum_value" }],
      });
    }
    return deps.uow.run(async (context) => {
      const { org } = await lockedAdminContext(context, scope);
      // FR-041, FR-043: checked against the organization type read under the lock.
      if (!isRoleCompatible(input.role, org.organizationType)) {
        throw roleIncompatible();
      }
      const role = input.role as OrganizationRole;
      const code = generateCode();
      const record = await context.repositories.invitations.create(scope, {
        role,
        codeHash: hashInvitationCode(secret, code),
        expiresAt: new Date(now().getTime() + lifetimeSeconds * 1000),
      });
      await context.audit.record({
        actor: scope.callerUserId,
        action: "invitation.create",
        resource: `invitation:${record.id}`,
        outcome: "SUCCESS",
        correlationId: input.correlationId,
        metadata: {
          organizationId: scope.organizationId,
          invitationId: record.id,
          role,
        },
      });
      return { ...toView(record), code };
    });
  }

  /** Any ACTIVE member may not list: Admin_Role only (route table). The code is never returned. */
  async function list(scope: TenantScope): Promise<readonly InvitationView[]> {
    if (!isAdminRole(scope.callerRole)) throw forbidden();
    return deps.uow.run(async ({ repositories }) =>
      (await repositories.invitations.list(scope)).map(toView),
    );
  }

  async function revoke(input: RevokeInvitationInput): Promise<InvitationView> {
    const { scope } = input;
    return deps.uow.run(async (context) => {
      await lockedAdminContext(context, scope);
      const existing = await context.repositories.invitations.findById(
        scope,
        input.invitationId,
      );
      if (existing === null) throw notFound();
      if (existing.status !== "PENDING") throw invalidStateTransition();
      const revoked = await context.repositories.invitations.revoke(
        scope,
        existing.id,
      );
      if (!revoked) throw invalidStateTransition();
      await context.audit.record({
        actor: scope.callerUserId,
        action: "invitation.revoke",
        resource: `invitation:${existing.id}`,
        outcome: "SUCCESS",
        correlationId: input.correlationId,
        metadata: {
          organizationId: scope.organizationId,
          invitationId: existing.id,
        },
      });
      return toView({ ...existing, status: "REVOKED" });
    });
  }

  type AcceptOutcome =
    | { readonly ok: true; readonly view: AcceptedInvitationView }
    | { readonly ok: false };

  async function accept(
    input: AcceptInvitationInput,
  ): Promise<AcceptedInvitationView> {
    const secret = secretOrThrow();
    const limit = positiveNumber(deps.policy.invitationFailedAttemptLimit);
    // The window of the failed-attempt count is one invitation lifetime (no extra policy value).
    const windowSeconds = positiveNumber(deps.policy.invitationLifetimeSeconds);
    if (limit === undefined || windowSeconds === undefined) {
      throw policyNotConfigured();
    }
    const outcome = await deps.uow.run(
      async (context): Promise<AcceptOutcome> => {
        const { repositories } = context;
        const at = now();
        const failures =
          await repositories.invitations.countFailedAcceptsForInternal(
            input.userId,
            new Date(at.getTime() - windowSeconds * 1000),
          );
        // SEC-007: over the limit, a correct code is not even looked up.
        if (failures >= limit) throw rateLimited();

        const fail = async (): Promise<AcceptOutcome> => {
          await context.audit.record({
            actor: input.userId,
            action: "invitation.accept",
            resource: "invitation:unresolved",
            outcome: "FAILURE",
            correlationId: input.correlationId,
          });
          return { ok: false };
        };

        if (typeof input.code !== "string" || !CODE_SHAPE.test(input.code)) {
          return fail();
        }
        const hash = hashInvitationCode(secret, input.code);
        const found =
          await repositories.invitations.findByCodeHashForInternal(hash);
        if (found === null || !constantTimeEqual(found.codeHash, hash)) {
          return fail();
        }

        // Invitation row lock first, then the organization row lock (same order on every path).
        const locked = await repositories.invitations.lockByIdForInternal(
          found.id,
        );
        if (locked === null || locked.status !== "PENDING") return fail();
        if (locked.expiresAt <= at) {
          await repositories.invitations.markExpiredForInternal(found.id);
          return fail();
        }
        const org = await lockOrganizationForUpdate(
          context.tx,
          found.organizationId,
        );
        if (org === null) return fail();
        if (org.status === "SUSPENDED") throw organizationSuspended();
        if (!isRoleCompatible(found.role, org.organizationType)) {
          throw roleIncompatible();
        }

        // FR-048: duplicate membership leaves the invitation unused (this transaction rolls back).
        const existing = await repositories.memberships.findActiveForInternal(
          found.organizationId,
          input.userId,
        );
        if (existing !== null) throw membershipAlreadyExists();
        let membership;
        try {
          membership = await repositories.memberships.addForInternal(
            found.organizationId,
            input.userId,
            found.role,
          );
        } catch (error) {
          if (isUniqueViolation(error)) throw membershipAlreadyExists();
          throw error;
        }
        const marked = await repositories.invitations.markAcceptedForInternal(
          found.id,
          input.userId,
        );
        if (!marked) return fail();

        await context.audit.record({
          actor: input.userId,
          action: "invitation.accept",
          resource: `invitation:${found.id}`,
          outcome: "SUCCESS",
          correlationId: input.correlationId,
          metadata: {
            organizationId: found.organizationId,
            invitationId: found.id,
            role: found.role,
          },
        });
        await context.outbox.add(
          buildMembershipChanged(
            {
              eventId: newId(),
              occurredAt: at.toISOString(),
              correlationId: input.correlationId,
              causationId: null,
            },
            {
              organizationId: found.organizationId,
              userId: input.userId,
              role: found.role,
              action: "ADDED",
            },
          ),
        );
        return {
          ok: true,
          view: {
            organizationId: found.organizationId,
            membershipId: membership.id,
            role: found.role,
          },
        };
      },
    );
    if (!outcome.ok) throw invitationInvalid();
    return outcome.view;
  }

  return { create, list, revoke, accept };
}

export type ManageInvitations = ReturnType<typeof createManageInvitations>;
