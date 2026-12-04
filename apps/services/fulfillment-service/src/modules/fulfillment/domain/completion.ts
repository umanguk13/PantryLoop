import type { FulfillmentStatus } from "./fulfillment-status.ts";
import type { Decimal } from "./quantity-ledger.ts";

export function canComplete(input: {
  readonly status: FulfillmentStatus;
  readonly isHeld: boolean;
  readonly recipientReceivedQuantity: Decimal | null;
  readonly verifiedCompletedQuantity: Decimal | null;
  readonly donationCompletedEmittedAt: Date | null;
}): boolean {
  return (
    input.status === "RECEIPT_CONFIRMED" &&
    !input.isHeld &&
    input.donationCompletedEmittedAt === null &&
    input.recipientReceivedQuantity !== null &&
    input.recipientReceivedQuantity.isFinite() &&
    input.recipientReceivedQuantity.comparedTo(0) > 0 &&
    input.verifiedCompletedQuantity !== null &&
    input.verifiedCompletedQuantity.isFinite() &&
    input.verifiedCompletedQuantity.comparedTo(0) > 0
  );
}
