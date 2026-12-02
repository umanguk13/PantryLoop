/**
 * Accept use case for delivery-mode reservations (FR-030, FR-034, NFR-006, AC-007).
 *
 * Legal only for the NGO side, when `fulfillmentMode === DELIVERY_PARTNER` and status is `RESERVED`.
 * Self-pickup reservations become `ACCEPTED` only through donor approval (FR-031), so accepting one here is
 * an invalid transition. The caller passes the `ReservationTenantScope` resolved by the scope middleware.
 *
 * One transaction: idempotency lookup, guarded `RESERVED -> ACCEPTED` update (affected rows 0 is a lost race
 * and maps to 409 INVALID_STATE_TRANSITION), status history, audit event, `ReservationAccepted` outbox row and
 * idempotency record. No address or contact is read or written (FR-035).
 */
import { randomUUID } from "node:crypto";
import { forbidden, notFound } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import { buildReservationAccepted } from "../../../messaging/events.ts";
import { hashPayload } from "../domain/idempotency.ts";
import {
  isInvalidTransition,
  nextReservationStatus,
  type FulfillmentMode,
  type ReservationStatus,
} from "../domain/reservation-status.ts";
import type { ReservationTenantScope } from "../domain/tenant-scope.ts";
import type { NewIdempotencyRecord } from "../infrastructure/prisma/idempotency.repository.ts";
import type { AcceptOptions } from "../infrastructure/prisma/reservation.repository.ts";
import type { NewStatusHistory } from "../infrastructure/prisma/status-history.repository.ts";
import type {
  AuditWriterPort,
  OutboxWriterPort,
} from "../infrastructure/prisma/unit-of-work.ts";
import { isUniqueViolation } from "../infrastructure/prisma/unique-violation.ts";
import {
  idempotencyKeyReused,
  invalidStateTransition,
} from "../presentation/errors.ts";
import { SYSTEM_PRODUCER, type ReserveResult } from "./reserve.ts";

export const ACCEPT_ACTION = "reservation.accept";

export interface AcceptInput {
  /** Resolved by `resolveReservationScope`. Carries the reservation id and the caller's side. */
  readonly scope: ReservationTenantScope;
  readonly idempotencyKey: string;
  readonly correlationId?: string;
}

export interface AcceptedReservationRecord {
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

export interface AcceptRepositories {
  readonly reservations: {
    findById(
      access: ReservationTenantScope,
      reservationId: string,
    ): Promise<AcceptedReservationRecord | null>;
    accept(
      access: ReservationTenantScope,
      reservationId: string,
      options?: AcceptOptions,
    ): Promise<number>;
  };
  readonly statusHistory: {
    append(
      access: ReservationTenantScope,
      reservationId: string,
      entry: NewStatusHistory,
    ): Promise<unknown>;
  };
  readonly idempotency: {
    find(
      userId: string,
      key: string,
    ): Promise<{
      readonly payloadHash: string;
      readonly responseStatus: number;
      readonly responseBody: unknown;
    } | null>;
    insert(record: NewIdempotencyRecord): Promise<number>;
  };
}

export interface AcceptTransactionContext {
  readonly repositories: AcceptRepositories;
  readonly audit: AuditWriterPort;
  readonly outbox: OutboxWriterPort;
}

export interface AcceptUnitOfWork {
  run<T>(work: (ctx: AcceptTransactionContext) => Promise<T>): Promise<T>;
}

export interface AcceptDependencies {
  readonly unitOfWork: AcceptUnitOfWork;
  readonly now?: () => Date;
  readonly newEventId?: () => string;
}

export type AcceptUseCase = (input: AcceptInput) => Promise<ReserveResult>;

class IdempotencyConflict extends Error {
  constructor() {
    super("idempotency record already exists");
    this.name = "IdempotencyConflict";
  }
}

function toView(row: AcceptedReservationRecord): Record<string, unknown> {
  return {
    id: row.id,
    donationId: row.donationId,
    donorOrganizationId: row.donorOrganizationId,
    ngoOrganizationId: row.ngoOrganizationId,
    fulfillmentMode: row.fulfillmentMode,
    status: row.status,
    collectionDeadline: row.collectionDeadline.toISOString(),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createAccept(deps: AcceptDependencies): AcceptUseCase {
  const now = deps.now ?? ((): Date => new Date());
  const newEventId = deps.newEventId ?? randomUUID;

  const execute = (input: AcceptInput): Promise<ReserveResult> => {
    const { scope } = input;
    const reservationId = scope.reservationId;
    const userId = scope.callerUserId;
    const payloadHash = hashPayload({ action: "accept", reservationId });

    return deps.unitOfWork.run(async (ctx) => {
      const existing = await ctx.repositories.idempotency.find(
        userId,
        input.idempotencyKey,
      );
      if (existing !== null) {
        if (existing.payloadHash !== payloadHash) throw idempotencyKeyReused();
        return {
          status: existing.responseStatus,
          body: existing.responseBody,
        };
      }

      const current = await ctx.repositories.reservations.findById(
        scope,
        reservationId,
      );
      if (current === null) throw notFound();

      const next = nextReservationStatus(
        current.status as ReservationStatus,
        "acceptDeliveryMode",
        current.fulfillmentMode as FulfillmentMode,
      );
      if (isInvalidTransition(next)) throw invalidStateTransition();

      const affected = await ctx.repositories.reservations.accept(
        scope,
        reservationId,
        { fulfillmentMode: "DELIVERY_PARTNER" },
      );
      if (affected === 0) throw invalidStateTransition();

      const updated = await ctx.repositories.reservations.findById(
        scope,
        reservationId,
      );
      if (updated === null) throw invalidStateTransition();

      await ctx.repositories.statusHistory.append(scope, reservationId, {
        fromStatus: "RESERVED",
        toStatus: next,
        actor: userId,
        reason: "accepted",
      });
      await ctx.audit.record({
        actor: userId,
        action: ACCEPT_ACTION,
        resource: `reservation:${reservationId}`,
        outcome: "SUCCESS",
        ...(input.correlationId === undefined
          ? {}
          : { correlationId: input.correlationId }),
        metadata: {
          reservationId,
          donationId: updated.donationId,
          aggregateVersion: updated.version,
          fromStatus: "RESERVED",
          toStatus: next,
        },
      });
      const event: EventEnvelope = {
        eventId: newEventId(),
        eventType: "ReservationAccepted",
        schemaVersion: 1,
        occurredAt: now().toISOString(),
        correlationId: input.correlationId ?? "",
        causationId: null,
        producer: SYSTEM_PRODUCER,
        aggregateId: reservationId,
        payload: {
          ...buildReservationAccepted({
            reservationId,
            donationId: updated.donationId,
            ngoOrganizationId: updated.ngoOrganizationId,
            donorOrganizationId: updated.donorOrganizationId,
            fulfillmentMode: "DELIVERY_PARTNER",
            aggregateVersion: updated.version,
          }),
        },
      };
      await ctx.outbox.add(event);

      const view = toView(updated);
      const stored = await ctx.repositories.idempotency.insert({
        key: input.idempotencyKey,
        userId,
        payloadHash,
        responseStatus: 200,
        responseBody: view as NewIdempotencyRecord["responseBody"],
      });
      if (stored === 0) throw new IdempotencyConflict();
      return { status: 200, body: view };
    });
  };

  return async (input: AcceptInput): Promise<ReserveResult> => {
    // Only the reserving NGO accepts. Donors approve through the donor-approval path, admins do not accept.
    if (input.scope.actingAs !== "NGO") throw forbidden();
    try {
      return await execute(input);
    } catch (error) {
      if (
        !(error instanceof IdempotencyConflict) &&
        !isUniqueViolation(error)
      ) {
        throw error;
      }
      // A concurrent request with the same key committed first: replay it (or report the lost race).
      return execute(input).catch((again: unknown) => {
        throw again instanceof IdempotencyConflict
          ? invalidStateTransition()
          : again;
      });
    }
  };
}
