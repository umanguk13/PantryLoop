// Task 5.6: ReservationCancelled/ReservationExpired/DonationCancelled/DonationExpired
// mark ENDED_WITHOUT_COMPLETION unless the donation already completed (AC-014).
export { consumeImpactEvent } from "./consume-impact-event.ts";
export const ENDED_EVENT_TYPES = [
  "ReservationCancelled",
  "ReservationExpired",
  "DonationCancelled",
  "DonationExpired",
] as const;
