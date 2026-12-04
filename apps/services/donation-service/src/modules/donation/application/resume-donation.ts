import { generateCorrelationId } from "@pantryloop/backend-common";
import {
  isInvalidTransition,
  nextListingStatus,
} from "../domain/listing-status.ts";
import { checkPublicationCompleteness } from "../domain/publication-completeness.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import { buildDonationUpdated } from "../../../messaging/events.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import {
  donationIncomplete,
  invalidStateTransition,
  versionConflict,
} from "../presentation/errors.ts";
import type { HoldKind } from "../domain/hold.ts";
import type { CreateDonationActor } from "./create-donation.ts";
import { toDonationRepresentation } from "./donation-representation.ts";
import {
  assertDonorRole,
  assertOrganizationVerified,
  denyLifecycle,
  reservableOf,
  type LifecycleOutcome,
} from "./lifecycle-common.ts";

/**
 * Resume a Donation paused by the donor (FR-065). Re-runs the completeness check (FR-061) and the
 * organization check (FR-062), refuses while any Hold is active (FR-088), then emits `DonationUpdated`.
 * A Hold never changes Listing_Status (A-17), so every PAUSED Donation is a DONOR pause today. A resume
 * with an active Hold is refused as INVALID_STATE_TRANSITION.
 */

export interface ResumeDonationInput {
  readonly expectedVersion: number;
}

export interface ResumeDonationCommand {
  readonly actor: CreateDonationActor;
  readonly donationId: string;
  readonly input: ResumeDonationInput;
  readonly correlationId?: string;
}

export interface ResumeDonationDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
  readonly now?: () => Date;
}

export interface ResumeDonationResult {
  readonly status: 200;
  readonly body: unknown;
}

export async function resumeDonation(
  deps: ResumeDonationDeps,
  command: ResumeDonationCommand,
): Promise<ResumeDonationResult> {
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
    }): Promise<LifecycleOutcome<ResumeDonationResult>> => {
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
        "RESUME",
        row.availabilityStatus,
      );
      if (isInvalidTransition(next)) throw invalidStateTransition();
      if (row.aggregateVersion !== input.expectedVersion) {
        throw versionConflict(row.aggregateVersion);
      }
      const holds = await repositories.holds.listActive(scope, donationId);
      if (holds.length > 0) throw invalidStateTransition();
      assertOrganizationVerified(actor);

      const [publicLocation, privateLocation, declaration] = await Promise.all([
        repositories.locations.findPublic(scope, donationId),
        repositories.locations.findPrivate(scope, donationId),
        repositories.declarations.findLatest(scope, donationId),
      ]);
      const completeness = checkPublicationCompleteness(
        {
          foodName: row.foodName,
          category: row.categoryCode,
          quantity:
            row.currentQuantity === null ? null : Number(row.currentQuantity),
          unit: row.currentUnitCode,
          hasPickupLocation:
            publicLocation !== null && privateLocation !== null,
          collectionDeadline: row.collectionDeadlineAt,
          donorConfirmed: declaration !== null,
        },
        deps.policy.categoryCatalog,
        now,
      );
      if (!completeness.complete) {
        throw donationIncomplete(completeness.missingFieldCodes);
      }

      const updated = await repositories.donations.update(
        scope,
        donationId,
        input.expectedVersion,
        { listingStatus: next, updatedAt: now },
      );
      if (updated === null) throw versionConflict();

      await repositories.history.appendStatusChange(scope, donationId, {
        fromListingStatus: row.listingStatus,
        toListingStatus: updated.listingStatus,
      });
      await audit.record({
        actor: scope.userId,
        action: "DONATION_RESUMED",
        resource: `donation:${donationId}`,
        outcome: "SUCCESS",
        ...correlation,
        metadata: {
          donationId,
          donorOrganizationId: scope.organizationId,
          aggregateVersion: updated.aggregateVersion,
        },
      });
      await outbox.add(
        buildDonationUpdated(
          {
            donationId,
            aggregateVersion: updated.aggregateVersion,
            reservable: reservableOf(
              updated,
              holds.map((hold) => hold.kind as HoldKind),
              now,
            ),
            // The schema requires at least one code. Resume changes the listing status, not a content field.
            changedFieldCodes: ["listingStatus"],
          },
          {
            correlationId: command.correlationId ?? generateCorrelationId(),
            occurredAt: now.toISOString(),
          },
        ),
      );

      return {
        kind: "done",
        result: { status: 200, body: toDonationRepresentation(updated) },
      };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;
  return outcome.result;
}
