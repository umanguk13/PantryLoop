// Task 5.5 (correlatable part): RecipientReceiptConfirmed correlates through the
// reservationId recorded at DonationReserved time; it sets recipientConfirmedQuantity
// only and never verified impact. Shared path: consume-impact-event.ts.
export { consumeImpactEvent } from "./consume-impact-event.ts";
export const RECIPIENT_RECEIPT_EVENT_TYPES = [
  "RecipientReceiptConfirmed",
] as const;
