/**
 * No-show use case (FR-060, FR-061, FR-064, AC-015, AC-019).
 *
 * An active member of the reserving NGO or the donating organization (A-06) records that an ACCEPTED
 * reservation's pickup did not happen.
 *
 * Pickup window anchor (assumption, documented here because requirements and design leave it open):
 * the window is measured from the reservation's stored `collectionDeadline`. The window has elapsed when
 * `now >= collectionDeadline + pickupWindowMinutes`. That is the only stored time that says when pickup was
 * due. Acceptance time is not stored on the reservation, and the status history is not a reliable anchor.
 * The length comes only from configuration (`pickupWindowMinutes`, OD-03). When it is unset the use case
 * fails closed with POLICY_NOT_CONFIGURED before any read or write. No default is invented.
 * Note: the expiry sweep also moves ACCEPTED reservations past `collectionDeadline` to EXPIRED. A no-show
 * can therefore be recorded only while that sweep is off or has not yet reached the row. The Product Owner
 * should settle the interplay together with OD-01 and OD-03.
 *
 * One transaction: guarded UPDATE (status ACCEPTED only, affected-row check), exactly one NoShowRecord
 * (appealStatus PENDING), status history, audit event, `ReservationCancelled` with `noShow: true`.
 * The reason lives in the NoShowRecord (and the status history reason) only. It is never in audit metadata
 * or an event. Nothing outside this service's reservation schema is touched (FR-061).
 * Platform_Admin does not record no-shows, so that scope is refused.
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
import type { NewNoShow } from "../infrastructure/prisma/no-show.repository.ts";
import type { NewStatusHistory } from "../infrastructure/prisma/status-history.repository.ts";
import type {
  AuditWriterPort,
  OutboxWriterPort,
} from "../infrastructure/prisma/unit-of-work.ts";
import {
  invalidStateTransition,
  policyNotConfigured,
} from "../presentation/errors.ts";
import { SYSTEM_PRODUCER, type ReservationView } from "./reserve.ts";
import type { CancelReservationRow } from "./cancel.ts";

export const NO_SHOW_ACTION = "reservation.no_show";

const MS_PER_MINUTE = 60_000;

export interface NoShowInput {
  /** Resolved by the scope middleware after membership verification. */
  readonly scope: ReservationTenantScope;
  /** Free text. Validated at the boundary. Stored only in the NoShowRecord and status history. */
  readonly reason: string;
  readonly correlationId?: string;
}

export interface NoShowResult {
  readonly status: number;
  readonly body: ReservationView;
}

export type NoShowReservationRow = CancelReservationRow;

/** The part of the repository set the use case needs. The real `ReservationRepositories` satisfies it. */
export interface NoShowRepositories {
  readonly reservations: {
    findById(
      access: ReservationTenantScope,
      reservationId: string,
    ): Promise<NoShowReservationRow | null>;
    markNoShow(
      access: ReservationTenantScope,
      reservationId: string,
    ): Promise<number>;
  };
  readonly statusHistory: {
    append(
      access: ReservationTenantScope,
      reservationId: string,
      entry: NewStatusHistory,
    ): Promise<unknown>;
  };
  readonly noShows: {
    create(
      access: ReservationTenantScope,
      reservationId: string,
      data: NewNoShow,
    ): Promise<unknown>;
  };
}

export interface NoShowTransactionContext {
  readonly repositories: NoShowRepositories;
  readonly audit: AuditWriterPort;
  readonly outbox: OutboxWriterPort;
}

export interface NoShowUnitOfWork {
  run<T>(work: (ctx: NoShowTransactionContext) => Promise<T>): Promise<T>;
}

export interface NoShowDependencies {
  readonly unitOfWork: NoShowUnitOfWork;
  /** Configured pickup window in minutes (OD-03). Unset means the operation fails closed. */
  readonly pickupWindowMinutes?: number | undefined;
  readonly now?: () => Date;
  readonly newEventId?: () => string;
}

export type NoShowUseCase = (input: NoShowInput) => Promise<NoShowResult>;

function toView(row: NoShowReservationRow): ReservationView {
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

export function createNoShow(deps: NoShowDependencies): NoShowUseCase {
  const now = deps.now ?? ((): Date => new Date());
  const newEventId = deps.newEventId ?? randomUUID;

  return async (input: NoShowInput): Promise<NoShowResult> => {
    const { scope } = input;
    if (scope.actingAs === "PLATFORM_ADMIN") {
      throw forbidden("Platform administrators do not record no-shows.");
    }
    const { pickupWindowMinutes } = deps;
    // FR-064, AC-019: fail closed before any read or write.
    if (pickupWindowMinutes === undefined) throw policyNotConfigured();

    const reportedBy = scope.actingAs === "NGO" ? "NGO" : "DONOR";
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
        "recordNoShow",
        current.fulfillmentMode as FulfillmentMode,
      );
      if (isInvalidTransition(next)) throw invalidStateTransition();

      const windowClosesAt =
        current.collectionDeadline.getTime() +
        pickupWindowMinutes * MS_PER_MINUTE;
      if (now().getTime() < windowClosesAt) throw invalidStateTransition();

      // Zero rows: a concurrent transition won (FR-044 pattern).
      const affected = await ctx.repositories.reservations.markNoShow(
        scope,
        reservationId,
      );
      if (affected === 0) throw invalidStateTransition();

      const updated = await ctx.repositories.reservations.findById(
        scope,
        reservationId,
      );
      if (updated === null) throw invalidStateTransition();

      await ctx.repositories.noShows.create(scope, reservationId, {
        reportedBy: scope.callerUserId,
        reason: input.reason,
      });
      await ctx.repositories.statusHistory.append(scope, reservationId, {
        fromStatus,
        toStatus: "NO_SHOW",
        actor: scope.callerUserId,
        reason: input.reason,
      });
      await ctx.audit.record({
        actor: scope.callerUserId,
        action: NO_SHOW_ACTION,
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
          toStatus: "NO_SHOW",
          cancelledBy: reportedBy,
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
            cancelledBy: reportedBy,
            noShow: true,
            aggregateVersion: updated.version,
          }),
        },
      };
      await ctx.outbox.add(event);
      return { status: 200, body: toView(updated) };
    });
  };
}
