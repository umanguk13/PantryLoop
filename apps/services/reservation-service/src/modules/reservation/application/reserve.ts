/**
 * Reserve use case: the forward path of the Reserve_Saga (FR-001 to FR-013, FR-002, FR-003).
 *
 * Order, as in the design:
 *   1. Idempotency check (FR-009, FR-010). A replay returns the stored response and calls no dependency.
 *   2. Fetch the Reservability_Snapshot (Donation) and the Eligibility_Snapshot (Organization). Any failure
 *      is UPSTREAM_UNAVAILABLE with `details.dependency` and nothing is written (FR-005).
 *   3. Reservability (FR-007), then the organization/membership pre-check (FR-013).
 *   4. `eligibility/evaluate` (Matching). A failed mandatory check is NOT_ELIGIBLE (FR-006).
 *   5. One transaction: reservation RESERVED, status history "created", audit event, `DonationReserved`
 *      outbox row, idempotency record (FR-001, FR-012, NFR-011). The partial unique index on active
 *      reservations is the final safeguard: a lost race is DONATION_ALREADY_RESERVED (FR-002, FR-003).
 *
 * The whole quantity is claimed from the snapshot. The request carries no quantity (FR-004). Snapshots live
 * in memory for this call only (DO-005). The view returned carries no address or contact (PRV-001).
 */
import { randomUUID } from "node:crypto";
import { AppError } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import { buildDonationReserved } from "../../../messaging/events.ts";
import {
  eligibilityReasonCode,
  failsOrganizationPreCheck,
  ORGANIZATION_NOT_ELIGIBLE,
} from "../domain/eligibility-reason.ts";
import { hashPayload } from "../domain/idempotency.ts";
import type {
  FulfillmentMode,
  ReservationStatus,
} from "../domain/reservation-status.ts";
import type { DonationServiceClient } from "../infrastructure/clients/donation-service-client.ts";
import type { MatchingServiceClient } from "../infrastructure/clients/matching-service-client.ts";
import type { OrganizationServiceClient } from "../infrastructure/clients/organization-service-client.ts";
import {
  dependencyUnavailable,
  type DependencyName,
  type OutboundCallContext,
} from "../infrastructure/clients/outbound-http.ts";
import type { NewReservation } from "../infrastructure/prisma/reservation.repository.ts";
import type { NewStatusHistory } from "../infrastructure/prisma/status-history.repository.ts";
import type { NewIdempotencyRecord } from "../infrastructure/prisma/idempotency.repository.ts";
import type {
  AuditWriterPort,
  OutboxWriterPort,
} from "../infrastructure/prisma/unit-of-work.ts";
import { isUniqueViolation } from "../infrastructure/prisma/unique-violation.ts";
import {
  donationAlreadyReserved,
  donationNotReservable,
  idempotencyKeyReused,
  notEligible,
} from "../presentation/errors.ts";

export const RESERVE_ACTION = "reservation.create";
export const SYSTEM_PRODUCER = "reservation-service";

export interface ReserveInput {
  readonly donationId: string;
  /** The NGO organization the caller reserves for. Verified through the Eligibility_Snapshot. */
  readonly organizationId: string;
  readonly fulfillmentMode: FulfillmentMode;
  readonly idempotencyKey: string;
  /** From the authenticated context, never from the request body. */
  readonly callerUserId: string;
  readonly correlationId?: string;
}

/** Response model for a reservation. No address, contact or free text (PRV-001). */
export type ReservationView = {
  readonly id: string;
  readonly donationId: string;
  readonly donorOrganizationId: string;
  readonly ngoOrganizationId: string;
  readonly fulfillmentMode: FulfillmentMode;
  readonly status: ReservationStatus;
  readonly collectionDeadline: string;
  readonly version: number;
  readonly createdAt: string;
};

export interface ReserveResult {
  readonly status: number;
  readonly body: unknown;
}

/** The part of the repository set the use case needs. The real `ReservationRepositories` satisfies it. */
export interface ReserveRepositories {
  readonly reservations: {
    insert(
      access: { readonly platformAdminBypass: true },
      data: NewReservation,
    ): Promise<ReservationRecord>;
  };
  readonly statusHistory: {
    append(
      access: { readonly platformAdminBypass: true },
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

export interface ReservationRecord {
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

export interface ReserveTransactionContext {
  readonly repositories: ReserveRepositories;
  readonly audit: AuditWriterPort;
  readonly outbox: OutboxWriterPort;
}

/** The unit of work as the use case sees it. `UnitOfWork<ReservationRepositories, ReservationTx>` satisfies it. */
export interface ReserveUnitOfWork {
  run<T>(work: (ctx: ReserveTransactionContext) => Promise<T>): Promise<T>;
}

export interface ReserveDependencies {
  readonly unitOfWork: ReserveUnitOfWork;
  readonly donation: DonationServiceClient;
  readonly organization: OrganizationServiceClient;
  readonly matching: MatchingServiceClient;
  readonly now?: () => Date;
  readonly newEventId?: () => string;
}

export type ReserveUseCase = (input: ReserveInput) => Promise<ReserveResult>;

/**
 * Bypass used for the insert of a new row. A new reservation has no id to scope by, and the caller's NGO
 * membership was verified from the Eligibility_Snapshot before this point.
 */
const SYSTEM_ACCESS = { platformAdminBypass: true } as const;

/** Marker for a lost idempotency insert race. Treated like a unique violation. */
class IdempotencyConflict extends Error {
  constructor() {
    super("idempotency record already exists");
    this.name = "IdempotencyConflict";
  }
}

type Replay =
  | { readonly kind: "new"; readonly payloadHash: string }
  | { readonly kind: "replay"; readonly response: ReserveResult };

function toView(row: ReservationRecord): ReservationView {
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

/** Calls one dependency. Anything but a not-found or an already-mapped outage becomes UPSTREAM_UNAVAILABLE. */
async function callDependency<T>(
  name: DependencyName,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.code === "NOT_FOUND" || error.code === "UPSTREAM_UNAVAILABLE")
    ) {
      throw error;
    }
    throw dependencyUnavailable(name);
  }
}

export function createReserve(deps: ReserveDependencies): ReserveUseCase {
  const now = deps.now ?? ((): Date => new Date());
  const newEventId = deps.newEventId ?? randomUUID;

  async function checkIdempotency(
    userId: string,
    key: string,
    payloadHash: string,
  ): Promise<Replay> {
    return deps.unitOfWork.run(async ({ repositories }) => {
      const existing = await repositories.idempotency.find(userId, key);
      if (existing === null) return { kind: "new", payloadHash } as const;
      if (existing.payloadHash !== payloadHash) throw idempotencyKeyReused();
      return {
        kind: "replay",
        response: {
          status: existing.responseStatus,
          body: existing.responseBody,
        },
      } as const;
    });
  }

  return async (input: ReserveInput): Promise<ReserveResult> => {
    const payloadHash = hashPayload({
      donationId: input.donationId,
      organizationId: input.organizationId,
      fulfillmentMode: input.fulfillmentMode,
    });

    // 1. Idempotency first (FR-009, FR-010).
    const first = await checkIdempotency(
      input.callerUserId,
      input.idempotencyKey,
      payloadHash,
    );
    if (first.kind === "replay") return first.response;

    // 2. Snapshots. Nothing is written if either fails (FR-005).
    const context: OutboundCallContext =
      input.correlationId === undefined
        ? {}
        : { correlationId: input.correlationId };
    const reservability = await callDependency("donation", () =>
      deps.donation.getReservabilitySnapshot(input.donationId, context),
    );
    let eligibility;
    try {
      eligibility = await callDependency("organization", () =>
        deps.organization.getEligibilitySnapshot(
          input.organizationId,
          input.callerUserId,
          context,
        ),
      );
    } catch (error) {
      // An unknown organization looks the same as an ineligible one (A-07).
      if (error instanceof AppError && error.code === "NOT_FOUND") {
        throw notEligible([ORGANIZATION_NOT_ELIGIBLE]);
      }
      throw error;
    }

    // 3. Reservability (FR-007), then the organization pre-check (FR-013, A-01).
    if (reservability.status !== "PUBLISHED") throw donationNotReservable();
    if (
      eligibility.organizationType !== "NGO" ||
      failsOrganizationPreCheck(eligibility)
    ) {
      throw notEligible([ORGANIZATION_NOT_ELIGIBLE]);
    }

    // 4. Mandatory checks, evaluated by Matching over the two snapshots (FR-006).
    const evaluation = await callDependency("matching", () =>
      deps.matching.evaluateEligibility(reservability, eligibility, context),
    );
    if (!evaluation.eligible) {
      const code = eligibilityReasonCode(evaluation);
      throw notEligible(code === null ? [] : [code]);
    }

    // 5. One transaction (FR-001, FR-012, NFR-011).
    try {
      return await deps.unitOfWork.run(async (ctx) => {
        const occurredAt = now();
        const row = await ctx.repositories.reservations.insert(SYSTEM_ACCESS, {
          donationId: reservability.donationId,
          donorOrganizationId: reservability.donorOrganizationId,
          ngoOrganizationId: eligibility.organizationId,
          fulfillmentMode: input.fulfillmentMode,
          collectionDeadline: new Date(reservability.collectionDeadline),
          donationAggregateVersion: reservability.aggregateVersion,
          createdBy: input.callerUserId,
        });
        await ctx.repositories.statusHistory.append(SYSTEM_ACCESS, row.id, {
          fromStatus: null,
          toStatus: "RESERVED",
          actor: input.callerUserId,
          reason: "created",
        });
        await ctx.audit.record({
          actor: input.callerUserId,
          action: RESERVE_ACTION,
          resource: `reservation:${row.id}`,
          outcome: "SUCCESS",
          ...(input.correlationId === undefined
            ? {}
            : { correlationId: input.correlationId }),
          metadata: {
            reservationId: row.id,
            donationId: row.donationId,
            aggregateVersion: row.version,
            fulfillmentMode: input.fulfillmentMode,
            ngoOrganizationId: row.ngoOrganizationId,
          },
        });
        const event: EventEnvelope = {
          eventId: newEventId(),
          eventType: "DonationReserved",
          schemaVersion: 1,
          occurredAt: occurredAt.toISOString(),
          // The outbox writer replaces an invalid or empty value with the request's or ambient ID.
          correlationId: input.correlationId ?? "",
          causationId: null,
          producer: SYSTEM_PRODUCER,
          aggregateId: row.id,
          // The builder returns a fixed-field object; the spread only widens it to the envelope's record type.
          payload: {
            ...buildDonationReserved({
              reservationId: row.id,
              donationId: row.donationId,
              ngoOrganizationId: row.ngoOrganizationId,
              fulfillmentMode: input.fulfillmentMode,
              aggregateVersion: row.version,
              occurredAt: occurredAt.toISOString(),
            }),
          },
        };
        await ctx.outbox.add(event);
        const view = toView(row);
        const stored = await ctx.repositories.idempotency.insert({
          key: input.idempotencyKey,
          userId: input.callerUserId,
          payloadHash,
          responseStatus: 201,
          responseBody: view,
        });
        if (stored === 0) throw new IdempotencyConflict();
        return { status: 201, body: view };
      });
    } catch (error) {
      if (
        !(error instanceof IdempotencyConflict) &&
        !isUniqueViolation(error)
      ) {
        throw error;
      }
      // Either another request won the donation, or a concurrent repeat of this key committed first.
      const again = await checkIdempotency(
        input.callerUserId,
        input.idempotencyKey,
        payloadHash,
      );
      if (again.kind === "replay") return again.response;
      throw donationAlreadyReserved();
    }
  };
}
