import { generateCorrelationId } from "@pantryloop/backend-common";
import {
  isInvalidTransition,
  nextListingStatus,
} from "../domain/listing-status.ts";
import type { HoldKind } from "../domain/hold.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import { buildDonationPaused } from "../../../messaging/events.ts";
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
  reservableOf,
  type LifecycleOutcome,
} from "./lifecycle-common.ts";

/**
 * Pause a PUBLISHED, AVAILABLE Donation (FR-064). Emits `DonationPaused` with pause kind `DONOR`.
 * A donor may pause while the organization is suspended or unverified: pausing only reduces exposure.
 */

export interface PauseDonationInput {
  readonly expectedVersion: number;
}

export interface PauseDonationCommand {
  readonly actor: CreateDonationActor;
  readonly donationId: string;
  readonly input: PauseDonationInput;
  readonly correlationId?: string;
}

export interface PauseDonationDeps {
  readonly uow: DonationUnitOfWork;
  readonly now?: () => Date;
}

export interface PauseDonationResult {
  readonly status: 200;
  readonly body: unknown;
}

export async function pauseDonation(
  deps: PauseDonationDeps,
  command: PauseDonationCommand,
): Promise<PauseDonationResult> {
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
    }): Promise<LifecycleOutcome<PauseDonationResult>> => {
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
        "PAUSE",
        row.availabilityStatus,
      );
      if (isInvalidTransition(next)) throw invalidStateTransition();
      if (row.aggregateVersion !== input.expectedVersion) {
        throw versionConflict(row.aggregateVersion);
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
        action: "DONATION_PAUSED",
        resource: `donation:${donationId}`,
        outcome: "SUCCESS",
        ...correlation,
        metadata: {
          donationId,
          donorOrganizationId: scope.organizationId,
          aggregateVersion: updated.aggregateVersion,
          pauseKind: "DONOR",
        },
      });
      const holds = await repositories.holds.listActive(scope, donationId);
      await outbox.add(
        buildDonationPaused(
          {
            donationId,
            aggregateVersion: updated.aggregateVersion,
            pauseKind: "DONOR",
            reservable: reservableOf(
              updated,
              holds.map((hold) => hold.kind as HoldKind),
              now,
            ),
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
