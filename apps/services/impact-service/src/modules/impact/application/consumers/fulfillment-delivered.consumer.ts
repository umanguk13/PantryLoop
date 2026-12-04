// Task 5.4 � BLOCKED: FulfillmentDelivered carries only fulfillmentId. See
// fulfillment-picked-up.consumer.ts; the same correlation gap applies.
export {
  BLOCKED_UNCORRELATED_EVENT_TYPES,
  consumeImpactEvent,
} from "./consume-impact-event.ts";
