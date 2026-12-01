import { generateCorrelationId } from "@pantryloop/backend-common";
import {
  isInvalidTransition,
  nextListingStatus,
} from "../domain/listing-status.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import { buildDonationCancelled } from "../../../messaging/events.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import {
  invalidStateTransition,
  versionConflict,
} from "../presentation/errors.ts";
import type { CreateDonationActor } from "./create-donation.ts";
import { toDonationRepresentation } from "./donation-representation.ts";
import {
  assertDonorRole,
  denyLifecycle,
  type LifecycleOutcome,
} from "./lifecycle-common.ts";

/**
 * Cancel a DRAFT, PUBLISHED or PAUSED Donation that is not COMPLETED (FR-066, AC-017). Allowed while the
 * organization is suspended, because cancelling only withdraws the listing. `DonationCancelled` is emitted
 * only when the Donation was published at least once (`publishedAt` is set). The reason code is recorded
 * with the actor; its catalog is not decided yet, so only the format is checked at the route.
 */

export interface CancelDonationInput {
  readonly expectedVersion: number;
  readonly reasonCode: string;
}

export interface CancelDonationCommand {
  readonly actor: CreateDonationActor;
  readonly donationId: string;
  readonly input: CancelDonationInput;
  readonly correlationId?: string;
}

export interface CancelDonationDeps {
  readonly uow: DonationUnitOfWork;
  readonly now?: () => Date;
}

export interface CancelDonationResult {
  readonly status: 200;
  readonly body: unknown;
  /** True when `DonationCancelled` was emitted. */
  readonly eventEmitted: boolean;
}

export async function cancelDonation(
  deps: CancelDonationDeps,
  command: CancelDonationCommand,
): Promise<CancelDonationResult> {
  const { actor, input, donationId } = command;
  assertDonorRole(actor);
  const now = (deps.now ?? (() => new Date()))();
  const scope: TenantScope = actor.scope;
  const correlation =
    command.correlationId === undefined
      ? {}
      : { correlationId: command.correlationId };

  const outcome = await deps.uow.run(
    async ({
      repositories,
      audit,
      outbox,
      lockDonation,
    }): Promise<LifecycleOutcome<CancelDonationResult>> => {
      await lockDonation(donationId);
      const row = await repositories.donations.findById(scope, donationId);
      if (row === null) {
        return denyLifecycle(
          audit,
          scope,
          donationId,
          "NOT_FOUND",
          correlation,
        );
      }
      const next = nextListingStatus(
        row.listingStatus,
        "CANCEL",
        row.availabilityStatus,
      );
      if (isInvalidTransition(next)) throw invalidStateTransition();
      if (row.aggregateVersion !== input.expectedVersion) {
        throw versionConflict(row.aggregateVersion);
      }

      const everPublished = row.publishedAt !== null;
      const updated = await repositories.donations.update(
        scope,
        donationId,
        input.expectedVersion,
        {
          listingStatus: next,
          cancelledAt: now,
          cancelReasonCode: input.reasonCode,
          updatedAt: now,
        },
      );
      if (updated === null) throw versionConflict();

      await repositories.history.appendStatusChange(scope, donationId, {
        fromListingStatus: row.listingStatus,
        toListingStatus: updated.listingStatus,
        reasonCode: input.reasonCode,
      });
      await audit.record({
        actor: scope.userId,
        action: "DONATION_CANCELLED",
        resource: `donation:${donationId}`,
        outcome: "SUCCESS",
        ...correlation,
        metadata: {
          donationId,
          donorOrganizationId: scope.organizationId,
          aggregateVersion: updated.aggregateVersion,
          reasonCode: input.reasonCode,
        },
      });
      if (everPublished) {
        await outbox.add(
          buildDonationCancelled(
            {
              donationId,
              donorOrganizationId: scope.organizationId,
              aggregateVersion: updated.aggregateVersion,
              reasonCode: input.reasonCode,
            },
            {
              correlationId: command.correlationId ?? generateCorrelationId(),
              occurredAt: now.toISOString(),
            },
          ),
        );
      }

      return {
        kind: "done",
        result: {
          status: 200,
          body: toDonationRepresentation(updated),
          eventEmitted: everPublished,
        },
      };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;
  return outcome.result;
}
