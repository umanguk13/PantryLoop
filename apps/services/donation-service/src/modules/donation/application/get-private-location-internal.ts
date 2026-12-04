import { AppError, badRequest, notFound } from "@pantryloop/backend-common";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import { upstreamUnavailable } from "../presentation/errors.ts";

/**
 * Internal owner-side private-location read (FR-093, PRV-002, task 15.3). NOT MOUNTED: ADR-0002 (OD-14) is
 * still Proposed, so no router wires this use case. The caller (Fulfillment) must already hold a grant, and
 * grant validation belongs to the ADR-0002 design. This use case only requires a non-empty purpose reference.
 * The audit entry carries the opaque purpose reference and never the address. Unknown donations and donations
 * without a location both give NOT_FOUND. A failed dependency gives UPSTREAM_UNAVAILABLE.
 */

export interface PrivateLocationInternalBody {
  readonly donationId: string;
  readonly exactAddress: string;
  readonly exactLat: number;
  readonly exactLng: number;
  readonly pickupInstructions: string | null;
}

export interface GetPrivateLocationInternalCommand {
  readonly donationId: string;
  readonly purposeRef: string;
  /** Verified service caller, used as the audit actor. */
  readonly callerService: string;
  readonly correlationId?: string;
}

export interface GetPrivateLocationInternalDeps {
  readonly uow: DonationUnitOfWork;
}

const PURPOSE_REF_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

type Outcome =
  | { readonly kind: "done"; readonly body: PrivateLocationInternalBody }
  | { readonly kind: "rejected"; readonly error: AppError };

export async function getPrivateLocationInternal(
  deps: GetPrivateLocationInternalDeps,
  command: GetPrivateLocationInternalCommand,
): Promise<PrivateLocationInternalBody> {
  const { donationId, purposeRef, callerService } = command;
  if (!PURPOSE_REF_PATTERN.test(purposeRef)) {
    throw badRequest("The purpose reference is required.");
  }
  const correlation =
    command.correlationId === undefined
      ? {}
      : { correlationId: command.correlationId };

  let outcome: Outcome;
  try {
    outcome = await deps.uow.run(
      async ({ repositories, audit }): Promise<Outcome> => {
        const donation =
          await repositories.donations.findByIdForInternal(donationId);
        const row =
          donation === null
            ? null
            : await repositories.locations.findPrivateForInternal(donationId);
        if (donation === null || row === null) {
          await audit.record({
            actor: callerService,
            action: "ACCESS_DENIED",
            resource: `donation:${donationId}`,
            outcome: "DENIED",
            ...correlation,
            metadata: {
              resourceType: "donation_location",
              reasonCode: "NOT_FOUND",
            },
          });
          return { kind: "rejected", error: notFound() };
        }
        await audit.record({
          actor: callerService,
          action: "PRIVATE_LOCATION_READ_INTERNAL",
          resource: `donation:${donationId}`,
          outcome: "SUCCESS",
          ...correlation,
          metadata: {
            donationId,
            donorOrganizationId: donation.donorOrganizationId,
            aggregateVersion: donation.aggregateVersion,
            purposeRef,
          },
        });
        return {
          kind: "done",
          body: {
            donationId,
            exactAddress: row.exactAddress,
            exactLat: row.exactLat,
            exactLng: row.exactLng,
            pickupInstructions: row.pickupInstructions,
          },
        };
      },
    );
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw upstreamUnavailable();
  }

  if (outcome.kind === "rejected") throw outcome.error;
  return outcome.body;
}
