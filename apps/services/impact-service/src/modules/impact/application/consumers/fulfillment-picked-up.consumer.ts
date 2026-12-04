// Task 5.4 � BLOCKED: FulfillmentPickedUp carries only fulfillmentId (no
// donationId/reservationId), so self-pickup cannot be correlated to a donation.
// Acknowledged without effect and without an Inbox record (replayable after the
// approved contract change). The domain transition for pickups already exists.
export {
  BLOCKED_UNCORRELATED_EVENT_TYPES,
  consumeImpactEvent,
} from "./consume-impact-event.ts";
