// Task 5.3: DonationPublished initializes the funnel state. Logic lives in the
// shared path so every consumer applies identical inbox, watermark and rollup rules.
export {
  consumeImpactEvent,
  isConsumedEventType,
} from "./consume-impact-event.ts";
export const DONATION_PUBLISHED_EVENT_TYPES = ["DonationPublished"] as const;
