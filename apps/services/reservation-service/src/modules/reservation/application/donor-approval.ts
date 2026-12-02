/**
 * Donor approval use case (FR-031 to FR-035, PRV-002).
 *
 * Legal only for a `NGO_SELF_PICKUP` reservation in status `RESERVED`, on the donor side. One transaction:
 *   grant -> ACCEPTED, one Consent_Record (PICKUP_ADDRESS_DISCLOSURE_APPROVAL), status history, audit,
 *            `ReservationAccepted` and `PickupDetailsAuthorized` outbox rows.
 *   deny  -> CANCELLED with reason DONOR_APPROVAL_DENIED, status history, audit, `ReservationCancelled`.
 *            No consent record is written.
 * The status change is a guarded UPDATE; zero affected rows (a lost race) is 409 INVALID_STATE_TRANSITION.
 * Event payloads come from the fixed-field builders, so no address or contact can reach them (FR-035).
 * This use case never reads or stores an address.
 */
import { randomUUID } from "node:crypto";
import { forbidden, notFound } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  buildPickupDetailsAuthorized,
  buildReservationAccepted,
  buildReservationCancelled,
} from "../../../messaging/events.ts";
import {
  isInvalidTransition,
  nextReservationStatus,
  type FulfillmentMode,
  type ReservationStatus,
} from "../domain/reservation-status.ts";
import type { ReservationTenantScope } from "../domain/tenant-scope.ts";
import type { NewConsent } from "../infrastructure/prisma/consent.repository.ts";
import { PICKUP_ADDRESS_DISCLOSURE_APPROVAL } from "../infrastructure/prisma/consent.repository.ts";
import type { NewStatusHistory } from "../infrastructure/prisma/status-history.repository.ts";
import type {
  AuditWriterPort,
  OutboxWriterPort,
} from "../infrastructure/prisma/unit-of-work.ts";
import {
  invalidStateTransition,
  policyNotConfigured,
} from "../presentation/errors.ts";
import type { ReservationView } from "./reserve.ts";

export const DONOR_APPROVAL_ACTION = "reservation.donor_approval";
export const DONOR_DENIAL_ACTION = "reservation.cancel";
export const DONOR_APPROVAL_DENIED = "DONOR_APPROVAL_DENIED";
const PRODUCER = "reservation-service";

export interface DonorApprovalInput {
  /** Resolved by the scope middleware. Carries the reservation id, the caller and the acting side. */
  readonly scope: ReservationTenantScope;
  /** true grants approval, false denies it (explicit denial, FR-033). */
  readonly approved: boolean;
  readonly correlationId?: string;
}

export interface DonorApprovalResult {
  readonly status: number;
  readonly body: ReservationView;
}

export interface DonorApprovalRecord {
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
export interface DonorApprovalRepositories {
  readonly reservations: {
    findById(
      scope: ReservationTenantScope,
      reservationId: string,
    ): Promise<DonorApprovalRecord | null>;
    accept(
      scope: ReservationTenantScope,
      reservationId: string,
      options: { readonly fulfillmentMode: FulfillmentMode },
    ): Promise<number>;
    cancel(
      scope: ReservationTenantScope,
      reservationId: string,
      options: { readonly allowedFrom: readonly ReservationStatus[] },
    ): Promise<number>;
  };
  readonly statusHistory: {
    append(
      scope: ReservationTenantScope,
      reservationId: string,
      entry: NewStatusHistory,
    ): Promise<unknown>;
  };
  readonly consents: {
    append(
      scope: ReservationTenantScope,
      reservationId: string,
      entry: NewConsent,
    ): Promise<{ readonly id: string }>;
  };
}

export interface DonorApprovalTransactionContext {
  readonly repositories: DonorApprovalRepositories;
  readonly audit: AuditWriterPort;
  readonly outbox: OutboxWriterPort;
}

export interface DonorApprovalUnitOfWork {
  run<T>(
    work: (ctx: DonorApprovalTransactionContext) => Promise<T>,
  ): Promise<T>;
}

export interface DonorApprovalDependencies {
  readonly unitOfWork: DonorApprovalUnitOfWork;
  /** Version of the donor-approval consent policy text, recorded on every grant (PRV-002). Configured, not defaulted. */
  readonly consentPolicyVersion?: string | undefined;
  readonly now?: () => Date;
  readonly newEventId?: () => string;
}

export type DonorApprovalUseCase = (
  input: DonorApprovalInput,
) => Promise<DonorApprovalResult>;

function toView(row: DonorApprovalRecord): ReservationView {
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

export function createDonorApproval(
  deps: DonorApprovalDependencies,
): DonorApprovalUseCase {
  const now = deps.now ?? ((): Date => new Date());
  const newEventId = deps.newEventId ?? randomUUID;

  return async (input) => {
    const { scope } = input;
    // Only the donating organization decides. The NGO side and the admin do not (FR-031).
    if (scope.actingAs !== "DONOR") throw forbidden();
    const consentPolicyVersion = deps.consentPolicyVersion;
    if (input.approved && consentPolicyVersion === undefined) {
      throw policyNotConfigured();
    }

    return deps.unitOfWork.run(async ({ repositories, audit, outbox }) => {
      const reservationId = scope.reservationId;
      const current = await repositories.reservations.findById(
        scope,
        reservationId,
      );
      if (current === null) throw notFound();

      const action = input.approved ? "donorApprove" : "donorDeny";
      const mode = current.fulfillmentMode as FulfillmentMode;
      const fromStatus = current.status as ReservationStatus;
      const next = nextReservationStatus(fromStatus, action, mode);
      if (isInvalidTransition(next)) throw invalidStateTransition();

      const changed = input.approved
        ? await repositories.reservations.accept(scope, reservationId, {
            fulfillmentMode: "NGO_SELF_PICKUP",
          })
        : await repositories.reservations.cancel(scope, reservationId, {
            allowedFrom: ["RESERVED"],
          });
      if (changed === 0) throw invalidStateTransition();

      const updated = await repositories.reservations.findById(
        scope,
        reservationId,
      );
      if (updated === null) throw notFound();

      const occurredAt = now().toISOString();
      const correlationId = input.correlationId;
      const emit = async (
        eventType: string,
        payload: Record<string, unknown>,
      ): Promise<void> => {
        const event: EventEnvelope = {
          eventId: newEventId(),
          eventType,
          schemaVersion: 1,
          occurredAt,
          // The outbox writer replaces an invalid or empty value with the request's or ambient ID.
          correlationId: correlationId ?? "",
          causationId: null,
          producer: PRODUCER,
          aggregateId: updated.id,
          payload,
        };
        await outbox.add(event);
      };

      await repositories.statusHistory.append(scope, reservationId, {
        fromStatus,
        toStatus: next,
        actor: scope.callerUserId,
        reason: input.approved
          ? "donor approval granted"
          : DONOR_APPROVAL_DENIED,
      });

      if (input.approved) {
        if (consentPolicyVersion === undefined) throw policyNotConfigured();
        const consent = await repositories.consents.append(
          scope,
          reservationId,
          {
            userId: scope.callerUserId,
            purpose: PICKUP_ADDRESS_DISCLOSURE_APPROVAL,
            policyVersion: consentPolicyVersion,
          },
        );
        await audit.record({
          actor: scope.callerUserId,
          action: DONOR_APPROVAL_ACTION,
          resource: `reservation:${updated.id}`,
          outcome: "SUCCESS",
          ...(correlationId === undefined ? {} : { correlationId }),
          metadata: {
            reservationId: updated.id,
            donationId: updated.donationId,
            aggregateVersion: updated.version,
            consentPolicyVersion,
          },
        });
        await emit("ReservationAccepted", {
          ...buildReservationAccepted({
            reservationId: updated.id,
            donationId: updated.donationId,
            ngoOrganizationId: updated.ngoOrganizationId,
            donorOrganizationId: updated.donorOrganizationId,
            fulfillmentMode: "NGO_SELF_PICKUP",
            aggregateVersion: updated.version,
          }),
        });
        await emit("PickupDetailsAuthorized", {
          ...buildPickupDetailsAuthorized({
            reservationId: updated.id,
            donationId: updated.donationId,
            ngoOrganizationId: updated.ngoOrganizationId,
            consentPolicyVersion,
            consentRecordId: consent.id,
            aggregateVersion: updated.version,
          }),
        });
      } else {
        await audit.record({
          actor: scope.callerUserId,
          action: DONOR_DENIAL_ACTION,
          resource: `reservation:${updated.id}`,
          outcome: "SUCCESS",
          ...(correlationId === undefined ? {} : { correlationId }),
          metadata: {
            reservationId: updated.id,
            donationId: updated.donationId,
            aggregateVersion: updated.version,
            fromStatus,
            toStatus: next,
            cancelledBy: "DONOR",
          },
        });
        await emit("ReservationCancelled", {
          ...buildReservationCancelled({
            reservationId: updated.id,
            donationId: updated.donationId,
            ngoOrganizationId: updated.ngoOrganizationId,
            donorOrganizationId: updated.donorOrganizationId,
            cancelledBy: "DONOR",
            noShow: false,
            aggregateVersion: updated.version,
          }),
        });
      }

      return { status: 200, body: toView(updated) };
    });
  };
}
