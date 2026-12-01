import {
  changeCurrentQuantity,
  declareOriginalQuantity,
  type QuantityValue,
} from "../domain/quantity-rules.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { DonationHistoryRepository } from "../infrastructure/prisma/donation-history.repository.ts";

/**
 * Quantity_History append for later quantity edits (FR-024, FR-025). Runs on the caller's transaction, so
 * the row commits or rolls back with the edit. The `ORIGINAL_DECLARED` row is written at first publication
 * by `recordOriginalQuantity` (task 7.3, called by publish in task 9.1).
 */

export interface QuantityHistoryDonation {
  readonly id: string;
  readonly originalQuantity: { toString(): string } | null;
  readonly originalUnitCode: string | null;
  readonly currentQuantity: { toString(): string } | null;
  readonly currentUnitCode: string | null;
}

function toValue(
  quantity: { toString(): string } | null,
  unitCode: string | null,
): QuantityValue | null {
  return quantity === null || unitCode === null
    ? null
    : { quantity: Number(quantity.toString()), unitCode };
}

/** Columns the publish update must write to fix the Original_Quantity. Merge into the publish patch. */
export interface OriginalQuantityPatch {
  readonly originalQuantity: string;
  readonly originalUnitCode: string;
}

/**
 * FR-024: for use by publish (task 9.1), on the publish transaction. At first publication it appends the
 * `ORIGINAL_DECLARED` row (previous empty, new = the donor-confirmed Current_Quantity, actor from the scope)
 * and returns the columns to merge into the same publish update. `donationVersion` is the version the
 * publish produces. If the donation already has an Original_Quantity (a republish after pause or resume)
 * nothing is written and null is returned, so the original is never modified.
 */
export async function recordOriginalQuantity(
  history: DonationHistoryRepository,
  scope: TenantScope,
  donation: QuantityHistoryDonation,
  donationVersion: number,
): Promise<OriginalQuantityPatch | null> {
  const original = toValue(
    donation.originalQuantity,
    donation.originalUnitCode,
  );
  const current = toValue(donation.currentQuantity, donation.currentUnitCode);
  if (original !== null) return null;
  if (current === null) {
    throw new Error("Cannot declare an Original_Quantity without a quantity.");
  }
  const change = declareOriginalQuantity({ original, current }, current);
  const entry = change.historyEntry;
  if (entry === null || entry.kind !== "ORIGINAL_DECLARED") return null;
  const appended = await history.appendQuantityChange(scope, donation.id, {
    kind: "ORIGINAL_DECLARED",
    newQuantity: entry.next.quantity.toString(),
    newUnitCode: entry.next.unitCode,
    donationVersion,
  });
  if (appended === null) {
    throw new Error("Donation is not owned by the caller.");
  }
  return {
    originalQuantity: entry.next.quantity.toString(),
    originalUnitCode: entry.next.unitCode,
  };
}

/**
 * Appends one `CHANGED` row when the Current_Quantity changes on a donation that already has an
 * Original_Quantity. A never-published draft has none, so its edits add no history. Returns true when a row
 * was appended. `donationVersion` is the version the edit produces.
 */
export async function appendQuantityChangedIfAny(
  history: DonationHistoryRepository,
  scope: TenantScope,
  donation: QuantityHistoryDonation,
  next: QuantityValue,
  donationVersion: number,
): Promise<boolean> {
  const original = toValue(
    donation.originalQuantity,
    donation.originalUnitCode,
  );
  if (original === null) return false;
  const change = changeCurrentQuantity(
    {
      original,
      current: toValue(donation.currentQuantity, donation.currentUnitCode),
    },
    next,
  );
  const entry = change.historyEntry;
  if (entry === null || entry.kind !== "CHANGED") return false;
  await history.appendQuantityChange(scope, donation.id, {
    kind: "CHANGED",
    previousQuantity: entry.previous.quantity.toString(),
    previousUnitCode: entry.previous.unitCode,
    newQuantity: entry.next.quantity.toString(),
    newUnitCode: entry.next.unitCode,
    donationVersion,
  });
  return true;
}
