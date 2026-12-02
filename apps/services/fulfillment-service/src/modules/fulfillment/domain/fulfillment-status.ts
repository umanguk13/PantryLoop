export type FulfillmentMode = "NGO_SELF_PICKUP" | "DELIVERY_PARTNER";

export type FulfillmentStatus =
  | "CREATED"
  | "COLLECTOR_DESIGNATED"
  | "TASK_OPEN"
  | "TASK_ASSIGNED"
  | "OPERATOR_ACCEPTED"
  | "PICKUP_CONFIRMED"
  | "HANDED_OVER"
  | "PICKED_UP"
  | "DELIVERED"
  | "RECEIPT_CONFIRMED"
  | "COMPLETED"
  | "CANCELLED"
  | "FAILED_PICKUP"
  | "FAILED_DELIVERY";

export type FulfillmentAction =
  | "create"
  | "designateCollector"
  | "replaceCollector"
  | "removeCollector"
  | "assignOperator"
  | "operatorAccept"
  | "operatorDecline"
  | "reassignOperator"
  | "adminUnassign"
  | "confirmPickup"
  | "confirmHandover"
  | "confirmPartnerPickup"
  | "confirmDropoff"
  | "confirmReceipt"
  | "complete"
  | "cancelUpstream"
  | "terminateByIncident"
  | "reportFailedPickup"
  | "reportFailedDelivery"
  | "reopen";

export interface InvalidTransition {
  readonly code: "INVALID_STATE_TRANSITION";
}

const BEFORE_CUSTODY: readonly FulfillmentStatus[] = [
  "CREATED",
  "COLLECTOR_DESIGNATED",
  "TASK_OPEN",
  "TASK_ASSIGNED",
  "OPERATOR_ACCEPTED",
  "PICKUP_CONFIRMED",
];
const SELF_ONLY: readonly FulfillmentStatus[] = [
  "CREATED",
  "COLLECTOR_DESIGNATED",
];
const DELIVERY_ONLY: readonly FulfillmentStatus[] = [
  "TASK_OPEN",
  "TASK_ASSIGNED",
  "OPERATOR_ACCEPTED",
  "PICKED_UP",
  "DELIVERED",
  "FAILED_DELIVERY",
];

export function nextFulfillmentStatus(
  current: FulfillmentStatus | null,
  action: FulfillmentAction,
  mode: FulfillmentMode,
): FulfillmentStatus | InvalidTransition {
  const invalid: InvalidTransition = { code: "INVALID_STATE_TRANSITION" };
  if (current === null) {
    return action === "create"
      ? mode === "NGO_SELF_PICKUP"
        ? "CREATED"
        : "TASK_OPEN"
      : invalid;
  }
  if (
    (mode === "NGO_SELF_PICKUP" && DELIVERY_ONLY.includes(current)) ||
    (mode === "DELIVERY_PARTNER" && SELF_ONLY.includes(current))
  )
    return invalid;
  switch (action) {
    case "designateCollector":
      return current === "CREATED" ? "COLLECTOR_DESIGNATED" : invalid;
    case "replaceCollector":
      return current === "COLLECTOR_DESIGNATED" ? current : invalid;
    case "removeCollector":
      return current === "COLLECTOR_DESIGNATED" ? "CREATED" : invalid;
    case "assignOperator":
      return current === "TASK_OPEN" ? "TASK_ASSIGNED" : invalid;
    case "operatorAccept":
      return current === "TASK_ASSIGNED" ? "OPERATOR_ACCEPTED" : invalid;
    case "operatorDecline":
    case "adminUnassign":
      return current === "TASK_ASSIGNED" || current === "OPERATOR_ACCEPTED"
        ? "TASK_OPEN"
        : invalid;
    case "reassignOperator":
      return current === "TASK_ASSIGNED" || current === "OPERATOR_ACCEPTED"
        ? "TASK_ASSIGNED"
        : invalid;
    case "confirmPickup":
      return current === "COLLECTOR_DESIGNATED" ||
        current === "OPERATOR_ACCEPTED"
        ? "PICKUP_CONFIRMED"
        : invalid;
    case "confirmHandover":
      return current === "PICKUP_CONFIRMED" ? "HANDED_OVER" : invalid;
    case "confirmPartnerPickup":
      return mode === "DELIVERY_PARTNER" && current === "HANDED_OVER"
        ? "PICKED_UP"
        : invalid;
    case "confirmDropoff":
      return current === "PICKED_UP" ? "DELIVERED" : invalid;
    case "confirmReceipt":
      return current ===
        (mode === "NGO_SELF_PICKUP" ? "HANDED_OVER" : "DELIVERED")
        ? "RECEIPT_CONFIRMED"
        : invalid;
    case "complete":
      return current === "RECEIPT_CONFIRMED" ? "COMPLETED" : invalid;
    case "cancelUpstream":
      return BEFORE_CUSTODY.includes(current) ? "CANCELLED" : invalid;
    case "terminateByIncident":
      return current === "COMPLETED" || current === "CANCELLED"
        ? invalid
        : "CANCELLED";
    case "reportFailedPickup":
      return BEFORE_CUSTODY.includes(current) ? "FAILED_PICKUP" : invalid;
    case "reportFailedDelivery":
      return current === "PICKED_UP" ? "FAILED_DELIVERY" : invalid;
    case "reopen":
      return mode === "DELIVERY_PARTNER" && current === "FAILED_PICKUP"
        ? "TASK_OPEN"
        : invalid;
    default:
      return invalid;
  }
}
