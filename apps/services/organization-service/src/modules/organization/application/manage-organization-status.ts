/**
 * Organization suspension and reactivation (FR-083, FR-084, FR-086; assumption for OD-05:
 * Platform_Admin only, reactivation restores the status held before suspension).
 *
 * One transaction per change: the organization row is locked (`FOR UPDATE`), the transition is
 * decided by the domain `nextOrganizationStatus`, then the status, the stored previous status, the
 * aggregate version, one `status_history` row, the `organization.suspend` / `organization.reactivate`
 * Audit_Event and the `OrganizationSuspended` / `OrganizationReactivated` event commit together.
 * The reason is stored only in `status_history`. It never reaches an event or audit metadata.
 *
 * Reason rules are a Product Owner decision (OD-05) and are unset, so no length or content default
 * is applied here: the reason must be a string with at least one non-blank character.
 *
 * `listStatusHistory` is the read side. A Platform_Admin sees every field. An Admin_Role member sees
 * the transitions without the reason and without the acting admin's identity (fail closed until the
 * Product Owner decides otherwise).
 */
import { randomUUID } from "node:crypto";
import { badRequest, notFound } from "@pantryloop/backend-common";
import {
  buildOrganizationReactivated,
  buildOrganizationSuspended,
  type SuspendableStatus,
} from "../../../messaging/events.ts";
import { isInvalidTransition } from "../domain/invalid-transition.ts";
import {
  nextOrganizationStatus,
  type OrganizationStatus,
} from "../domain/organization-status.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import { lockOrganizationForUpdate } from "../infrastructure/prisma/organization-lock.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { OrganizationUnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import {
  invalidStateTransition,
  versionConflict,
} from "../presentation/errors.ts";

export interface ChangeOrganizationStatusInput {
  /** Verified identity of the Platform_Admin performing the change (FR-102). */
  readonly actorUserId: string;
  readonly organizationId: string;
  readonly reason: unknown;
  readonly correlationId: string;
}

export interface ChangeOrganizationStatusResult {
  readonly organizationId: string;
  readonly status: OrganizationStatus;
  readonly aggregateVersion: number;
}

export type StatusHistoryInput =
  | { readonly view: "all"; readonly organizationId: string }
  | { readonly view: "organization"; readonly scope: TenantScope };

export interface StatusHistoryEntryView {
  readonly id: string;
  readonly fromStatus: string;
  readonly toStatus: string;
  readonly occurredAt: string;
  readonly reason?: string | null;
  readonly actorUserId?: string;
}

export interface ManageOrganizationStatusDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

/** Trims the reason. Throws `VALIDATION_FAILED` without echoing the value. */
export function validateStatusReason(reason: unknown): string {
  const value = typeof reason === "string" ? reason.trim() : "";
  if (value.length === 0) {
    throw badRequest("The request body is not valid.", {
      issues: [{ field: "reason", code: "invalid_reason" }],
    });
  }
  return value;
}

export function createManageOrganizationStatus(
  deps: ManageOrganizationStatusDeps,
) {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;

  async function change(
    action: "suspend" | "reactivate",
    input: ChangeOrganizationStatusInput,
  ): Promise<ChangeOrganizationStatusResult> {
    const reason = validateStatusReason(input.reason);
    return deps.uow.run(async ({ repositories, audit, outbox, tx }) => {
      // Serializes concurrent status changes: the second sees the first's result.
      const locked = await lockOrganizationForUpdate(tx, input.organizationId);
      if (locked === null) throw notFound();
      const current = await repositories.organizations.findByIdForInternal(
        input.organizationId,
      );
      if (current === null) throw notFound();

      const next = nextOrganizationStatus(
        current.status,
        action,
        current.statusBeforeSuspension ?? undefined,
      );
      if (isInvalidTransition(next)) throw invalidStateTransition();

      const applied = await repositories.organizations.updateStatusForInternal(
        input.organizationId,
        current.aggregateVersion,
        {
          status: next,
          // Held only while SUSPENDED; cleared on reactivation.
          statusBeforeSuspension: action === "suspend" ? current.status : null,
        },
      );
      if (!applied) throw versionConflict();
      const aggregateVersion = current.aggregateVersion + 1;

      await repositories.statusHistory.appendForInternal({
        organizationId: input.organizationId,
        fromStatus: current.status,
        toStatus: next,
        reason,
        actorUserId: input.actorUserId,
      });

      // `next`/`current.status` are PENDING or VERIFIED on the side being reported (domain guarantees it).
      const heldStatus = (
        action === "suspend" ? current.status : next
      ) as SuspendableStatus;
      await audit.record({
        actor: input.actorUserId,
        action:
          action === "suspend"
            ? "organization.suspend"
            : "organization.reactivate",
        resource: `organization:${input.organizationId}`,
        outcome: "SUCCESS",
        correlationId: input.correlationId,
        metadata: {
          organizationId: input.organizationId,
          aggregateVersion,
          ...(action === "suspend"
            ? { previousStatus: heldStatus }
            : { restoredStatus: heldStatus }),
        },
      });

      const ctx = {
        eventId: newId(),
        occurredAt: now().toISOString(),
        correlationId: input.correlationId,
        causationId: null,
      };
      await outbox.add(
        action === "suspend"
          ? buildOrganizationSuspended(ctx, {
              organizationId: input.organizationId,
              aggregateVersion,
              previousStatus: heldStatus,
            })
          : buildOrganizationReactivated(ctx, {
              organizationId: input.organizationId,
              aggregateVersion,
              restoredStatus: heldStatus,
            }),
      );

      return {
        organizationId: input.organizationId,
        status: next,
        aggregateVersion,
      };
    });
  }

  async function listStatusHistory(
    input: StatusHistoryInput,
  ): Promise<{ readonly items: readonly StatusHistoryEntryView[] }> {
    return deps.uow.run(async ({ repositories }) => {
      if (input.view === "all") {
        const org = await repositories.organizations.findByIdForInternal(
          input.organizationId,
        );
        if (org === null) throw notFound();
        const rows = await repositories.statusHistory.listForInternal(
          input.organizationId,
        );
        return {
          items: rows.map((r) => ({
            id: r.id,
            fromStatus: r.fromStatus,
            toStatus: r.toStatus,
            reason: r.reason,
            actorUserId: r.actorUserId,
            occurredAt: r.occurredAt.toISOString(),
          })),
        };
      }
      const rows = await repositories.statusHistory.list(input.scope);
      return {
        items: rows.map((r) => ({
          id: r.id,
          fromStatus: r.fromStatus,
          toStatus: r.toStatus,
          occurredAt: r.occurredAt.toISOString(),
        })),
      };
    });
  }

  return {
    suspend: (input: ChangeOrganizationStatusInput) => change("suspend", input),
    reactivate: (input: ChangeOrganizationStatusInput) =>
      change("reactivate", input),
    listStatusHistory,
  };
}

export type ManageOrganizationStatus = ReturnType<
  typeof createManageOrganizationStatus
>;
