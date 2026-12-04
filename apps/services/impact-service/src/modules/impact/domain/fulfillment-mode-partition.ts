// Fulfillment-mode partitioning (task 2.10, FR-033). Exhaustive and non-overlapping:
// every row lands in exactly one of the three partitions. Pure, no I/O.
import type { FulfillmentModeCode } from "./funnel-state.ts";

export interface FulfillmentModePartition<T> {
  readonly selfPickup: readonly T[];
  readonly deliveryPartner: readonly T[];
  readonly unassigned: readonly T[];
}

export function partitionByFulfillmentMode<
  T extends { readonly fulfillmentMode?: FulfillmentModeCode | undefined },
>(rows: readonly T[]): FulfillmentModePartition<T> {
  const selfPickup: T[] = [];
  const deliveryPartner: T[] = [];
  const unassigned: T[] = [];
  for (const row of rows) {
    if (row.fulfillmentMode === "NGO_SELF_PICKUP") selfPickup.push(row);
    else if (row.fulfillmentMode === "DELIVERY_PARTNER")
      deliveryPartner.push(row);
    else unassigned.push(row);
  }
  return { selfPickup, deliveryPartner, unassigned };
}
