// Task 5.5 � BLOCKED part: QuantityDiscrepancyReported carries only fulfillmentId
// (no donationId/reservationId), so it cannot be correlated without the approved
// upstream contract change recorded in tasks.md. The message is acknowledged without
// effect and without an Inbox record, so an approved contract revision can replay it.
// The post-completion adjustment path itself is implemented and audited: it runs for
// a pendingDiscrepancy applied at DonationCompleted time.
export {
  BLOCKED_UNCORRELATED_EVENT_TYPES,
  consumeImpactEvent,
} from "./consume-impact-event.ts";
