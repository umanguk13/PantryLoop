// Task 5.7: OrganizationSuspended/OrganizationReactivated are acknowledged through
// the Inbox with no projection change (reserved for a future need).
export { consumeImpactEvent } from "./consume-impact-event.ts";
export const ORGANIZATION_STATUS_EVENT_TYPES = [
  "OrganizationSuspended",
  "OrganizationReactivated",
] as const;
