import type { Prisma } from "../infrastructure/prisma/generated/client.ts";

type DonationRow = Prisma.DonationGetPayload<object>;

/**
 * Owner-facing Donation representation (FR-046, FR-103). JSON-safe, so it can be stored as an idempotent
 * response. Holds no private location, no creator identity and no organization identifier.
 */
export interface DonationRepresentation {
  readonly id: string;
  readonly listingStatus: string;
  readonly availabilityStatus: string;
  readonly version: number;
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
  readonly quantity: number | null;
  readonly unitCode: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const iso = (value: Date | null): string | null =>
  value === null ? null : value.toISOString();

export function toDonationRepresentation(
  row: DonationRow,
): DonationRepresentation {
  return {
    id: row.id,
    listingStatus: row.listingStatus,
    availabilityStatus: row.availabilityStatus,
    version: row.aggregateVersion,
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
    quantity: row.currentQuantity === null ? null : Number(row.currentQuantity),
    unitCode: row.currentUnitCode,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
