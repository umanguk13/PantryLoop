// Task 5.3: DonationReserved sets reserved quantity, NGO organization, fulfillment
// mode and the reservation correlation key. Shared path: consume-impact-event.ts.
export { consumeImpactEvent } from "./consume-impact-event.ts";
export const DONATION_RESERVED_EVENT_TYPES = ["DonationReserved"] as const;
