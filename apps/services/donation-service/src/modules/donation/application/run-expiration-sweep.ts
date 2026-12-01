import { generateCorrelationId } from "@pantryloop/backend-common";
import {
  isInvalidTransition,
  nextListingStatus,
} from "../domain/listing-status.ts";
import { buildDonationExpired } from "../../../messaging/events.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";

/**
 * One expiration sweep (FR-068 to FR-070, AC-018). Expires PUBLISHED or PAUSED, AVAILABLE donations whose
 * collection deadline has been reached. Each donation runs in its own transaction: the row is claimed with
 * `FOR UPDATE SKIP LOCKED`, so concurrent sweepers expire each donation once, and one failing donation does
 * not roll back the others. The transition records the "system" actor in status history, writes a
 * `DONATION_EXPIRED` audit event and an outbox `DonationExpired` event in the same transaction.
 * RESERVED donations are not expired here (A-07).
 */

export const SYSTEM_ACTOR = "system";
export const EXPIRATION_REASON_CODE = "COLLECTION_DEADLINE_PASSED";
export const DEFAULT_SWEEP_BATCH_SIZE = 100;

export interface RunExpirationSweepOptions {
  readonly uow: DonationUnitOfWork;
  readonly now?: () => Date;
  /** Most donations expired by one sweep. Remaining ones wait for the next run. Positive integer. */
  readonly batchSize?: number;
  /** Narrows the sweep to one donor organization. Not used by the scheduled job. */
  readonly donorOrganizationId?: string;
  /** Called with the donation id and error when one donation fails. The sweep continues with the others. */
  readonly onDonationError?: (donationId: string, error: unknown) => void;
  /** Stops the sweep between donations, for a clean shutdown. */
  readonly shouldStop?: () => boolean;
}

export interface ExpirationSweepResult {
  readonly expiredIds: readonly string[];
  readonly failedIds: readonly string[];
}

export async function runExpirationSweep(
  options: RunExpirationSweepOptions,
): Promise<ExpirationSweepResult> {
  const batchSize = options.batchSize ?? DEFAULT_SWEEP_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError("batchSize must be an integer of 1 or more");
  }
  const now = (options.now ?? (() => new Date()))();
  const correlationId = generateCorrelationId();
  const expiredIds: string[] = [];
  const failedIds: string[] = [];

  while (expiredIds.length < batchSize && options.shouldStop?.() !== true) {
    const claimed: { id: string | null } = { id: null };
    try {
      const expiredId = await options.uow.run(
        async ({ repositories, audit, outbox }) => {
          const claim =
            await repositories.donations.claimNextDueForExpiryForInternal(now, {
              excludeIds: failedIds,
              ...(options.donorOrganizationId === undefined
                ? {}
                : { donorOrganizationId: options.donorOrganizationId }),
            });
          if (claim === null) return null;
          claimed.id = claim.id;

          const row = await repositories.donations.findByIdForInternal(
            claim.id,
          );
          if (row === null) return null;
          const next = nextListingStatus(
            row.listingStatus,
            "EXPIRE",
            row.availabilityStatus,
          );
          if (isInvalidTransition(next)) {
            throw new Error("Claimed donation is not eligible for expiry");
          }
          const updated = await repositories.donations.updateForInternal(
            row.id,
            row.aggregateVersion,
            { listingStatus: next, updatedAt: now },
          );
          if (updated === null) {
            throw new Error("Donation changed while being expired");
          }

          await repositories.history.appendStatusChangeForInternal(
            row.id,
            {
              fromListingStatus: row.listingStatus,
              toListingStatus: updated.listingStatus,
              reasonCode: EXPIRATION_REASON_CODE,
            },
            SYSTEM_ACTOR,
          );
          await audit.record({
            actor: SYSTEM_ACTOR,
            action: "DONATION_EXPIRED",
            resource: `donation:${row.id}`,
            outcome: "SUCCESS",
            correlationId,
            metadata: {
              donationId: row.id,
              donorOrganizationId: row.donorOrganizationId,
              aggregateVersion: updated.aggregateVersion,
            },
          });
          await outbox.add(
            buildDonationExpired(
              {
                donationId: row.id,
                aggregateVersion: updated.aggregateVersion,
              },
              { correlationId, occurredAt: now.toISOString() },
            ),
          );
          return row.id;
        },
      );
      if (expiredId === null) break;
      expiredIds.push(expiredId);
    } catch (error) {
      // The transaction rolled back, so the row is unchanged. Skip it for the rest of this sweep.
      if (claimed.id === null) throw error;
      failedIds.push(claimed.id);
      options.onDonationError?.(claimed.id, error);
    }
  }
  return { expiredIds, failedIds };
}
