/**
 * Account status and platform roles (FR-100, FR-101, FR-102, FR-061, A-04).
 *
 * `disableAccount` / `enableAccount` run in one transaction: the `account_status` change and the
 * Audit_Event (with its `AuditEventRecorded` outbox event) commit or roll back together. The actor
 * is always the verified identity of the Platform_Admin (FR-102). The caller must already have
 * passed the Platform_Admin gate; these use cases do not grant or revoke any platform role (FR-101).
 *
 * `readAccountContext` is the read side for the Membership_Snapshot (FR-060, FR-061): no row means
 * ACTIVE, a DISABLED row means DISABLED, and `platformRoles` lists PLATFORM_ADMIN when assigned.
 *
 * The reason is validated and stored on disable. Enabling deletes the row (absence means ACTIVE),
 * so an enable reason is validated and required but is not persisted: audit metadata is built from
 * an allowlist that excludes free text (SEC-008).
 */
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { OrganizationUnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import { badRequest } from "@pantryloop/backend-common";
import { invalidStateTransition } from "../presentation/errors.ts";

export const MAX_ACCOUNT_REASON_LENGTH = 500;

export type AccountStatusValue = "ACTIVE" | "DISABLED";
export type PlatformRoleValue = "PLATFORM_ADMIN";

export interface AccountContext {
  readonly accountStatus: AccountStatusValue;
  readonly platformRoles: readonly PlatformRoleValue[];
}

export interface ChangeAccountStatusInput {
  /** Verified identity of the Platform_Admin performing the change. */
  readonly actorUserId: string;
  readonly targetUserId: string;
  readonly reason: string;
  readonly correlationId: string;
}

export interface ChangeAccountStatusResult {
  readonly userId: string;
  readonly accountStatus: AccountStatusValue;
}

export interface ManageAccountsDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
}

/** Trims and validates a reason. Throws `VALIDATION_FAILED` without echoing the value. */
export function validateAccountReason(reason: unknown): string {
  const value = typeof reason === "string" ? reason.trim() : "";
  if (value.length === 0 || value.length > MAX_ACCOUNT_REASON_LENGTH) {
    throw badRequest("The request body is not valid.", {
      issues: [{ field: "reason", code: "invalid_reason" }],
    });
  }
  return value;
}

export function createManageAccounts(deps: ManageAccountsDeps) {
  async function disableAccount(
    input: ChangeAccountStatusInput,
  ): Promise<ChangeAccountStatusResult> {
    const reason = validateAccountReason(input.reason);
    return deps.uow.run(async ({ repositories, audit }) => {
      const existing = await repositories.accountStatus.findForInternal(
        input.targetUserId,
      );
      if (existing !== null && existing.status === "DISABLED") {
        throw invalidStateTransition("The account is already disabled.");
      }
      await repositories.accountStatus.disableForInternal(
        input.targetUserId,
        reason,
        input.actorUserId,
      );
      await audit.record({
        actor: input.actorUserId,
        action: "account.status_change",
        resource: `account:${input.targetUserId}`,
        outcome: "SUCCESS",
        correlationId: input.correlationId,
        metadata: {
          targetUserId: input.targetUserId,
          previousStatus: "ACTIVE",
          newStatus: "DISABLED",
        },
      });
      return { userId: input.targetUserId, accountStatus: "DISABLED" as const };
    });
  }

  async function enableAccount(
    input: ChangeAccountStatusInput,
  ): Promise<ChangeAccountStatusResult> {
    validateAccountReason(input.reason);
    return deps.uow.run(async ({ repositories, audit }) => {
      const wasDisabled = await repositories.accountStatus.enableForInternal(
        input.targetUserId,
      );
      if (!wasDisabled) {
        throw invalidStateTransition("The account is not disabled.");
      }
      await audit.record({
        actor: input.actorUserId,
        action: "account.status_change",
        resource: `account:${input.targetUserId}`,
        outcome: "SUCCESS",
        correlationId: input.correlationId,
        metadata: {
          targetUserId: input.targetUserId,
          previousStatus: "DISABLED",
          newStatus: "ACTIVE",
        },
      });
      return { userId: input.targetUserId, accountStatus: "ACTIVE" as const };
    });
  }

  /** Account status and platform roles for the Membership_Snapshot (FR-060, FR-061). */
  async function readAccountContext(userId: string): Promise<AccountContext> {
    return deps.uow.run(async ({ repositories }) =>
      accountContextOf(repositories, userId),
    );
  }

  return { disableAccount, enableAccount, readAccountContext };
}

/** Same read inside an existing transaction, for the snapshot use case (task 13.1). */
export async function accountContextOf(
  repositories: Pick<
    OrganizationRepositories,
    "accountStatus" | "platformRoles"
  >,
  userId: string,
): Promise<AccountContext> {
  const row = await repositories.accountStatus.findForInternal(userId);
  const isAdmin =
    await repositories.platformRoles.isPlatformAdminForInternal(userId);
  return {
    accountStatus:
      row !== null && row.status === "DISABLED" ? "DISABLED" : "ACTIVE",
    platformRoles: isAdmin ? ["PLATFORM_ADMIN"] : [],
  };
}

export type ManageAccounts = ReturnType<typeof createManageAccounts>;
