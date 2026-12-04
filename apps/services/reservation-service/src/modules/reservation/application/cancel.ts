/**
 * Cancel use case: the Cancel_Saga's first step (FR-040 to FR-044, AC-012, AC-013).
 *
 * The reserving NGO or the donating organization cancels a RESERVED or ACCEPTED reservation with a reason.
 * One transaction: guarded UPDATE (`WHERE status IN (...)`, affected-row check), status history with actor
 * and reason, audit event, `ReservationCancelled` outbox row. A lost race affects zero rows and is
 * INVALID_STATE_TRANSITION (FR-044); the whole transaction then rolls back.
 *
 * The free-text reason is stored in status history only. It never reaches audit metadata or an event
 * (audit metadata is allowlisted, the event builder names each field). Platform_Admin does not cancel
 * as a normal action, so that scope is refused.
 */
import { randomUUID } from "node:crypto";
import { forbidden, notFound } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import { buildReservationCancelled } from "../../../messaging/events.ts";
import {
  isInvalidTransition,
  nextReservationStatus,
  type FulfillmentMode,
  type ReservationStatus,
} from "../domain/reservation-status.ts";
import type { ReservationTenantScope } from "../domain/tenant-scope.ts";
import type { NewStatusHistory } from "../infrastructure/prisma/status-history.repository.ts";
import type {
  AuditWriterPort,
  OutboxWriterPort,
} from "../infrastructure/prisma/unit-of-work.ts";
import { invalidStateTransition } from "../presentation/errors.ts";
import { SYSTEM_PRODUCER, type ReservationView } from "./reserve.ts";

export const CANCEL_ACTION = "reservation.cancel";

export interface CancelInput {
  /** Resolved by the scope middleware after membership verification. */
  readonly scope: ReservationTenantScope;
  /** Free text. Validated at the boundary. */
  readonly reason: string;
  readonly correlationId?: string;
}

export interface CancelResult {
  readonly status: number;
  readonly body: ReservationView;
}

export interface CancelReservationRow {
  readonly id: string;
  readonly donationId: string;
  readonly donorOrganizationId: string;
  readonly ngoOrganizationId: string;
  readonly fulfillmentMode: string;
  readonly status: string;
  readonly collectionDeadline: Date;
  readonly version: number;
  readonly createdAt: Date;
}

/** The part of the repository set the use case needs. The real `ReservationRepositories` satisfies it. */
export interface CancelRepositories {
  readonly reservations: {
    findById(
      access: ReservationTenantScope,
      reservationId: string,
    ): Promise<CancelReservationRow | null>;
    cancel(
      access: ReservationTenantScope,
      reservationId: string,
      options?: { readonly allowedFrom?: readonly ReservationStatus[] },
    ): Promise<number>;
  };
  readonly statusHistory: {
    append(
      access: ReservationTenantScope,
      reservationId: string,
      entry: NewStatusHistory,
    ): Promise<unknown>;
  };
}

export interface CancelTransactionContext {
  readonly repositories: CancelRepositories;
  readonly audit: AuditWriterPort;
  readonly outbox: OutboxWriterPort;
}

export interface CancelUnitOfWork {
  run<T>(work: (ctx: CancelTransactionContext) => Promise<T>): Promise<T>;
}

export interface CancelDependencies {
  readonly unitOfWork: CancelUnitOfWork;
  readonly now?: () => Date;
  readonly newEventId?: () => string;
}

export type CancelUseCase = (input: CancelInput) => Promise<CancelResult>;

function toView(row: CancelReservationRow): ReservationView {
  return {
    id: row.id,
    donationId: row.donationId,
    donorOrganizationId: row.donorOrganizationId,
    ngoOrganizationId: row.ngoOrganizationId,
    fulfillmentMode: row.fulfillmentMode as FulfillmentMode,
    status: row.status as ReservationStatus,
    collectionDeadline: row.collectionDeadline.toISOString(),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createCancel(deps: CancelDependencies): CancelUseCase {
  const now = deps.now ?? ((): Date => new Date());
  const newEventId = deps.newEventId ?? randomUUID;

  return async (input: CancelInput): Promise<CancelResult> => {
    const { scope } = input;
    if (scope.actingAs === "PLATFORM_ADMIN") {
      throw forbidden("Platform administrators do not cancel reservations.");
    }
    const cancelledBy = scope.actingAs === "NGO" ? "NGO" : "DONOR";
    const reservationId = scope.reservationId;

    return deps.unitOfWork.run(async (ctx) => {
      const current = await ctx.repositories.reservations.findById(
        scope,
        reservationId,
      );
      if (current === null) throw notFound();

      const fromStatus = current.status as ReservationStatus;
      const next = nextReservationStatus(
        fromStatus,
        "cancel",
        current.fulfillmentMode as FulfillmentMode,
      );
      if (isInvalidTransition(next)) throw invalidStateTransition();

      // Guarded update pinned to the status just read, so the history's from-status is exact.
      // Zero rows: a concurrent transition won (FR-044).
      const affected = await ctx.repositories.reservations.cancel(
        scope,
        reservationId,
        { allowedFrom: [fromStatus] },
      );
      if (affected === 0) throw invalidStateTransition();

      const updated = await ctx.repositories.reservations.findById(
        scope,
        reservationId,
      );
      if (updated === null) throw invalidStateTransition();

      await ctx.repositories.statusHistory.append(scope, reservationId, {
        fromStatus,
        toStatus: "CANCELLED",
        actor: scope.callerUserId,
        reason: input.reason,
      });
      await ctx.audit.record({
        actor: scope.callerUserId,
        action: CANCEL_ACTION,
        resource: `reservation:${reservationId}`,
        outcome: "SUCCESS",
        ...(input.correlationId === undefined
          ? {}
          : { correlationId: input.correlationId }),
        // The reason is deliberately absent.
        metadata: {
          reservationId,
          donationId: updated.donationId,
          aggregateVersion: updated.version,
          fromStatus,
          toStatus: "CANCELLED",
          cancelledBy,
        },
      });
      const event: EventEnvelope = {
        eventId: newEventId(),
        eventType: "ReservationCancelled",
        schemaVersion: 1,
        occurredAt: now().toISOString(),
        correlationId: input.correlationId ?? "",
        causationId: null,
        producer: SYSTEM_PRODUCER,
        aggregateId: reservationId,
        payload: {
          ...buildReservationCancelled({
            reservationId,
            donationId: updated.donationId,
            ngoOrganizationId: updated.ngoOrganizationId,
            donorOrganizationId: updated.donorOrganizationId,
            cancelledBy,
            noShow: false,
            aggregateVersion: updated.version,
          }),
        },
      };
      await ctx.outbox.add(event);
      return { status: 200, body: toView(updated) };
    });
  };
}
