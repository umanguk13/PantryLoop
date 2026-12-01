import { badRequest, generateCorrelationId } from "@pantryloop/backend-common";
import {
  isInvalidTransition,
  nextListingStatus,
} from "../domain/listing-status.ts";
import { checkPublicationCompleteness } from "../domain/publication-completeness.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import { buildDonationPublished } from "../../../messaging/events.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import {
  donationIncomplete,
  invalidStateTransition,
  policyNotConfigured,
  versionConflict,
} from "../presentation/errors.ts";
import type { CreateDonationActor } from "./create-donation.ts";
import { toDonationRepresentation } from "./donation-representation.ts";
import {
  assertDonorRole,
  assertOrganizationVerified,
  denyLifecycle,
  type LifecycleOutcome,
} from "./lifecycle-common.ts";
import { recordOriginalQuantity } from "./quantity-history.ts";

/**
 * Publish a DRAFT Donation (FR-060 to FR-063, PRV-003, AC-007, AC-008). One transaction holds the row lock,
 * checks state, version, organization and declaration, runs the completeness check, records the
 * Original_Quantity and the Donor_Declaration, appends status history, audits and emits `DonationPublished`.
 * An unset declaration policy version fails closed before anything is written (OD-05).
 */

export interface PublishDonationInput {
  readonly expectedVersion: number;
  /** Declaration policy version the donor confirmed. Absent means no confirmation (DONOR_CONFIRMATION). */
  readonly declarationPolicyVersion?: string | undefined;
}

export interface PublishDonationCommand {
  readonly actor: CreateDonationActor;
  readonly donationId: string;
  readonly input: PublishDonationInput;
  readonly correlationId?: string;
}

export interface PublishDonationDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
  readonly now?: () => Date;
}

export interface PublishDonationResult {
  readonly status: 200;
  readonly body: unknown;
}

export async function publishDonation(
  deps: PublishDonationDeps,
  command: PublishDonationCommand,
): Promise<PublishDonationResult> {
  const { actor, input, donationId } = command;
  assertDonorRole(actor);
  const declarationPolicyVersion = deps.policy.declarationPolicyVersion;
  if (declarationPolicyVersion === undefined) throw policyNotConfigured();
  // FR-022: an unconfigured category catalog fails closed before completeness is evaluated.
  const categoryCatalog = deps.policy.categoryCatalog;
  if (categoryCatalog === undefined) throw policyNotConfigured();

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
    }): Promise<LifecycleOutcome<PublishDonationResult>> => {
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
        "PUBLISH",
        row.availabilityStatus,
      );
      if (isInvalidTransition(next)) throw invalidStateTransition();
      if (row.aggregateVersion !== input.expectedVersion) {
        throw versionConflict(row.aggregateVersion);
      }
      assertOrganizationVerified(actor);

      if (
        input.declarationPolicyVersion !== undefined &&
        input.declarationPolicyVersion !== declarationPolicyVersion
      ) {
        throw badRequest("The request is invalid.", {
          issues: [{ field: "declarationPolicyVersion", code: "MISMATCH" }],
        });
      }

      const [publicLocation, privateLocation] = await Promise.all([
        repositories.locations.findPublic(scope, donationId),
        repositories.locations.findPrivate(scope, donationId),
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
          donorConfirmed: input.declarationPolicyVersion !== undefined,
        },
        categoryCatalog,
        now,
      );
      if (!completeness.complete) {
        throw donationIncomplete(completeness.missingFieldCodes);
      }

      const version = row.aggregateVersion + 1;
      // FR-024: appended on this transaction, and its columns are written by the same update below.
      const original = await recordOriginalQuantity(
        repositories.history,
        scope,
        row,
        version,
      );
      const updated = await repositories.donations.update(
        scope,
        donationId,
        input.expectedVersion,
        {
          listingStatus: next,
          publishedAt: now,
          updatedAt: now,
          ...(original ?? {}),
        },
      );
      if (updated === null) throw versionConflict();

      await repositories.history.appendStatusChange(scope, donationId, {
        fromListingStatus: row.listingStatus,
        toListingStatus: updated.listingStatus,
      });
      await repositories.declarations.record(
        scope,
        donationId,
        declarationPolicyVersion,
        updated.aggregateVersion,
      );
      await audit.record({
        actor: scope.userId,
        action: "DONATION_PUBLISHED",
        resource: `donation:${donationId}`,
        outcome: "SUCCESS",
        ...correlation,
        metadata: {
          donationId,
          donorOrganizationId: scope.organizationId,
          aggregateVersion: updated.aggregateVersion,
        },
      });

      if (
        updated.originalQuantity === null ||
        updated.originalUnitCode === null ||
        updated.categoryCode === null ||
        updated.collectionDeadlineAt === null
      ) {
        throw new Error("Published donation is missing a required field.");
      }
      await outbox.add(
        buildDonationPublished(
          {
            donationId,
            donorOrganizationId: scope.organizationId,
            aggregateVersion: updated.aggregateVersion,
            categoryCode: updated.categoryCode,
            originalQuantity: updated.originalQuantity.toString(),
            originalUnitCode: updated.originalUnitCode,
            collectionDeadlineAt: updated.collectionDeadlineAt.toISOString(),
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
