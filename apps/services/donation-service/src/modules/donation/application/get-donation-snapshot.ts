import { AppError, notFound } from "@pantryloop/backend-common";
import type { Prisma } from "../infrastructure/prisma/generated/client.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import { upstreamUnavailable } from "../presentation/errors.ts";
import type { PublicLocationView } from "./read-donation.ts";

/**
 * Internal Donation_Snapshot (FR-091, AC-024). Declared fields, quantities, Public_Location, image identifiers,
 * version and status fields. It never carries the Private_Location, pickup instructions, creator identity,
 * image storage keys or Signed_URLs, or Donor_Declaration text. A read failure maps to `UPSTREAM_UNAVAILABLE`.
 */

type DonationRow = Prisma.DonationGetPayload<object>;
type PublicLocationRow = Prisma.DonationLocationPublicGetPayload<object>;
export interface DonationSnapshot {
  readonly id: string;
  readonly version: number;
  readonly donorOrganizationId: string;
  readonly listingStatus: string;
  readonly availabilityStatus: string;
  readonly foodName: string;
  readonly description: string | null;
  readonly categoryCode: string | null;
  readonly foodConditionCode: string | null;
  readonly allergenMode: string | null;
  readonly allergenCodes: readonly string[];
  readonly storageCodes: readonly string[];
  readonly handlingCodes: readonly string[];
  readonly preparedAt: string | null;
  readonly useByAt: string | null;
  readonly collectionWindowStartAt: string | null;
  readonly collectionDeadlineAt: string | null;
  readonly originalQuantity: number | null;
  readonly originalUnitCode: string | null;
  readonly currentQuantity: number | null;
  readonly currentUnitCode: string | null;
  readonly publishedAt: string | null;
  readonly publicLocation: PublicLocationView | null;
  readonly imageIds: readonly string[];
}

/** Maps authoritative rows to the snapshot shape. Shared by the single and bulk snapshot reads. */
export function buildDonationSnapshot(
  row: DonationRow,
  location: PublicLocationRow | null,
  images: readonly { readonly id: string }[],
): DonationSnapshot {
  return {
    id: row.id,
    version: row.aggregateVersion,
    donorOrganizationId: row.donorOrganizationId,
    listingStatus: row.listingStatus,
    availabilityStatus: row.availabilityStatus,
    foodName: row.foodName,
    description: row.description,
    categoryCode: row.categoryCode,
    foodConditionCode: row.foodConditionCode,
    allergenMode: row.allergenMode,
    allergenCodes: row.allergenCodes,
    storageCodes: row.storageCodes,
    handlingCodes: row.handlingCodes,
    preparedAt: iso(row.preparedAt),
    useByAt: iso(row.useByAt),
    collectionWindowStartAt: iso(row.collectionWindowStartAt),
    collectionDeadlineAt: iso(row.collectionDeadlineAt),
    originalQuantity: num(row.originalQuantity),
    originalUnitCode: row.originalUnitCode,
    currentQuantity: num(row.currentQuantity),
    currentUnitCode: row.currentUnitCode,
    publishedAt: iso(row.publishedAt),
    publicLocation:
      location === null
        ? null
        : {
            approxLat: location.approxLat,
            approxLng: location.approxLng,
            publicLabel: location.publicLabel,
            localityLabel: location.localityLabel,
          },
    imageIds: images.map((image) => image.id),
  };
}

export interface GetDonationSnapshotDeps {
  readonly uow: DonationUnitOfWork;
}

const iso = (value: Date | null): string | null =>
  value === null ? null : value.toISOString();
const num = (value: { toString(): string } | null): number | null =>
  value === null ? null : Number(value);

export async function getDonationSnapshot(
  deps: GetDonationSnapshotDeps,
  donationId: string,
): Promise<DonationSnapshot> {
  try {
    const snapshot = await deps.uow.run(
      async ({ repositories }): Promise<DonationSnapshot | null> => {
        const row =
          await repositories.donations.findByIdForInternal(donationId);
        if (row === null) return null;
        const location =
          await repositories.locations.findPublicForInternal(donationId);
        const images =
          await repositories.images.listActiveForInternal(donationId);
        return buildDonationSnapshot(row, location, images);
      },
    );
    if (snapshot === null) throw notFound();
    return snapshot;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw upstreamUnavailable();
  }
}
