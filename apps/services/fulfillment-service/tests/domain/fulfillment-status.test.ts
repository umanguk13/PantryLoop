import assert from "node:assert/strict";
import { test } from "node:test";
import {
  nextFulfillmentStatus,
  type FulfillmentAction,
  type FulfillmentMode,
  type FulfillmentStatus,
} from "../../src/modules/fulfillment/domain/fulfillment-status.ts";
import {
  isHeld,
  recalculateHold,
} from "../../src/modules/fulfillment/domain/hold.ts";

const statuses: readonly (FulfillmentStatus | null)[] = [
  null,
  "CREATED",
  "COLLECTOR_DESIGNATED",
  "TASK_OPEN",
  "TASK_ASSIGNED",
  "OPERATOR_ACCEPTED",
  "PICKUP_CONFIRMED",
  "HANDED_OVER",
  "PICKED_UP",
  "DELIVERED",
  "RECEIPT_CONFIRMED",
  "COMPLETED",
  "CANCELLED",
  "FAILED_PICKUP",
  "FAILED_DELIVERY",
];
const actions: readonly FulfillmentAction[] = [
  "create",
  "designateCollector",
  "replaceCollector",
  "removeCollector",
  "assignOperator",
  "operatorAccept",
  "operatorDecline",
  "reassignOperator",
  "adminUnassign",
  "confirmPickup",
  "confirmHandover",
  "confirmPartnerPickup",
  "confirmDropoff",
  "confirmReceipt",
  "complete",
  "cancelUpstream",
  "terminateByIncident",
  "reportFailedPickup",
  "reportFailedDelivery",
  "reopen",
];
type Row = readonly [
  FulfillmentStatus | null,
  FulfillmentAction,
  FulfillmentStatus,
];
const common: readonly Row[] = [
  ["PICKUP_CONFIRMED", "confirmHandover", "HANDED_OVER"],
  ["RECEIPT_CONFIRMED", "complete", "COMPLETED"],
  ["HANDED_OVER", "terminateByIncident", "CANCELLED"],
  ["PICKUP_CONFIRMED", "terminateByIncident", "CANCELLED"],
  ["RECEIPT_CONFIRMED", "terminateByIncident", "CANCELLED"],
  ["FAILED_PICKUP", "terminateByIncident", "CANCELLED"],
];
const self: readonly Row[] = [
  [null, "create", "CREATED"],
  ["CREATED", "designateCollector", "COLLECTOR_DESIGNATED"],
  ["CREATED", "terminateByIncident", "CANCELLED"],
  ["COLLECTOR_DESIGNATED", "terminateByIncident", "CANCELLED"],
  ["COLLECTOR_DESIGNATED", "replaceCollector", "COLLECTOR_DESIGNATED"],
  ["COLLECTOR_DESIGNATED", "removeCollector", "CREATED"],
  ["COLLECTOR_DESIGNATED", "confirmPickup", "PICKUP_CONFIRMED"],
  ["HANDED_OVER", "confirmReceipt", "RECEIPT_CONFIRMED"],
];
const delivery: readonly Row[] = [
  [null, "create", "TASK_OPEN"],
  ["TASK_OPEN", "assignOperator", "TASK_ASSIGNED"],
  ["TASK_ASSIGNED", "operatorAccept", "OPERATOR_ACCEPTED"],
  ["TASK_ASSIGNED", "operatorDecline", "TASK_OPEN"],
  ["OPERATOR_ACCEPTED", "operatorDecline", "TASK_OPEN"],
  ["TASK_ASSIGNED", "adminUnassign", "TASK_OPEN"],
  ["OPERATOR_ACCEPTED", "adminUnassign", "TASK_OPEN"],
  ["TASK_ASSIGNED", "reassignOperator", "TASK_ASSIGNED"],
  ["OPERATOR_ACCEPTED", "reassignOperator", "TASK_ASSIGNED"],
  ["OPERATOR_ACCEPTED", "confirmPickup", "PICKUP_CONFIRMED"],
  ["HANDED_OVER", "confirmPartnerPickup", "PICKED_UP"],
  ["PICKED_UP", "confirmDropoff", "DELIVERED"],
  ["DELIVERED", "confirmReceipt", "RECEIPT_CONFIRMED"],
  ["PICKED_UP", "terminateByIncident", "CANCELLED"],
  ["DELIVERED", "terminateByIncident", "CANCELLED"],
  ["PICKED_UP", "reportFailedDelivery", "FAILED_DELIVERY"],
  ["FAILED_PICKUP", "reopen", "TASK_OPEN"],
  ["TASK_OPEN", "terminateByIncident", "CANCELLED"],
  ["TASK_ASSIGNED", "terminateByIncident", "CANCELLED"],
  ["OPERATOR_ACCEPTED", "terminateByIncident", "CANCELLED"],
  ["FAILED_DELIVERY", "terminateByIncident", "CANCELLED"],
];

for (const mode of [
  "NGO_SELF_PICKUP",
  "DELIVERY_PARTNER",
] satisfies FulfillmentMode[]) {
  test(`${mode}: every legal and illegal lifecycle triple matches the declared table`, () => {
    const before: readonly FulfillmentStatus[] =
      mode === "NGO_SELF_PICKUP"
        ? ["CREATED", "COLLECTOR_DESIGNATED", "PICKUP_CONFIRMED"]
        : [
            "TASK_OPEN",
            "TASK_ASSIGNED",
            "OPERATOR_ACCEPTED",
            "PICKUP_CONFIRMED",
          ];
    const rows: Row[] = [
      ...common,
      ...(mode === "NGO_SELF_PICKUP" ? self : delivery),
    ];
    for (const status of before) {
      rows.push(
        [status, "cancelUpstream", "CANCELLED"],
        [status, "reportFailedPickup", "FAILED_PICKUP"],
      );
    }
    for (const status of statuses)
      for (const action of actions) {
        const expected = rows.find(
          ([from, trigger]) => from === status && trigger === action,
        );
        assert.deepEqual(
          nextFulfillmentStatus(status, action, mode),
          expected?.[2] ?? { code: "INVALID_STATE_TRANSITION" },
          `${mode}/${status}/${action}`,
        );
      }
  });
}

test("hold remains set until both incidents and donation pause are cleared", () => {
  assert.equal(isHeld(0, false), false);
  assert.equal(isHeld(1, false), true);
  assert.equal(recalculateHold(0, true), true);
  assert.equal(recalculateHold(2, true), true);
  assert.equal(recalculateHold(1, false), true);
});
