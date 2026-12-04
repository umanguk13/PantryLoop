import { AppError, notFound } from "@pantryloop/backend-common";
import { evaluateReservable } from "../domain/hold.ts";
import type { HoldKind, NotReservableReason } from "../domain/hold.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import { upstreamUnavailable } from "../presentation/errors.ts";

/**
 * Internal Reservability_Snapshot (FR-090, FR-094, AC-024). Computed at request time from the authoritative
 * row and its active Holds with `evaluateReservable`, never from a cache. Carries no address, contact, creator
 * identity, declaration text or storage key. Any failure to read the row maps to `UPSTREAM_UNAVAILABLE`.
 */

export interface ReservabilitySnapshot {
  readonly donationId: string;
  readonly version: number;
  readonly donorOrganizationId: string;
  readonly listingStatus: string;
  readonly availabilityStatus: string;
  readonly holdKinds: readonly HoldKind[];
  readonly collectionWindowStartAt: string | null;
  readonly collectionDeadlineAt: string | null;
  readonly quantity: number | null;
  readonly unitCode: string | null;
  readonly categoryCode: string | null;
  readonly reservable: boolean;
  readonly reasons: readonly NotReservableReason[];
}

export interface GetReservabilitySnapshotDeps {
  readonly uow: DonationUnitOfWork;
  /** Injected for tests. Defaults to the system clock. */
  readonly now?: () => Date;
}

const iso = (value: Date | null): string | null =>
  value === null ? null : value.toISOString();

export async function getReservabilitySnapshot(
  deps: GetReservabilitySnapshotDeps,
  donationId: string,
): Promise<ReservabilitySnapshot> {
  const now = (deps.now ?? (() => new Date()))();
  try {
    const snapshot = await deps.uow.run(
      async ({ repositories }): Promise<ReservabilitySnapshot | null> => {
        const row =
          await repositories.donations.findByIdForInternal(donationId);
        if (row === null) return null;
        const holds =
          await repositories.holds.listActiveForInternal(donationId);
        const holdKinds = holds.map((hold) => hold.kind);
        // A draft may lack a deadline or quantity. Missing values fail closed through the domain reasons.
        const evaluation = evaluateReservable({
          listingStatus: row.listingStatus,
          availabilityStatus: row.availabilityStatus,
          activeHolds: holdKinds,
          collectionDeadline: row.collectionDeadlineAt ?? new Date(0),
          now,
          currentQuantity:
            row.currentQuantity === null ? 0 : Number(row.currentQuantity),
        });
        return {
          donationId: row.id,
          version: row.aggregateVersion,
          donorOrganizationId: row.donorOrganizationId,
          listingStatus: row.listingStatus,
          availabilityStatus: row.availabilityStatus,
          holdKinds,
          collectionWindowStartAt: iso(row.collectionWindowStartAt),
          collectionDeadlineAt: iso(row.collectionDeadlineAt),
          quantity:
            row.currentQuantity === null ? null : Number(row.currentQuantity),
          unitCode: row.currentUnitCode,
          categoryCode: row.categoryCode,
          reservable: evaluation.reservable,
          reasons: evaluation.reasons,
        };
      },
    );
    if (snapshot === null) throw notFound();
    return snapshot;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw upstreamUnavailable();
  }
}
