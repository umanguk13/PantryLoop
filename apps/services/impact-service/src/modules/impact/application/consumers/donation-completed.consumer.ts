// Task 5.5 (correlatable part): DonationCompleted carries donationId and the
// authoritative verifiedQuantity (PL-008 contract); an unreconciled completion is
// audited. Shared path: consume-impact-event.ts.
export { consumeImpactEvent } from "./consume-impact-event.ts";
export const DONATION_COMPLETED_EVENT_TYPES = ["DonationCompleted"] as const;
