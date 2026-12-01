/**
 * Organization verification status machine (FR-083, FR-084, FR-086).
 * Pure, no I/O, never throws.
 */
import { invalidTransition } from "./invalid-transition.ts";
import type { InvalidTransition } from "./invalid-transition.ts";

export const ORGANIZATION_STATUSES = [
  "PENDING",
  "VERIFIED",
  "REJECTED",
  "SUSPENDED",
] as const;
export type OrganizationStatus = (typeof ORGANIZATION_STATUSES)[number];

export type OrganizationStatusAction =
  "approve" | "reject" | "resubmit" | "suspend" | "reactivate";

/**
 * Allowed transitions per FR-086:
 * PENDING->VERIFIED, PENDING->REJECTED, REJECTED->PENDING (resubmit),
 * PENDING->SUSPENDED, VERIFIED->SUSPENDED, SUSPENDED->status held before suspension.
 *
 * `statusBeforeSuspension` is the stored previous status, required for `reactivate`.
 * Only PENDING or VERIFIED are valid restore targets (the only statuses that can be suspended).
 */
export function nextOrganizationStatus(
  current: OrganizationStatus,
  action: OrganizationStatusAction,
  statusBeforeSuspension?: OrganizationStatus,
): OrganizationStatus | InvalidTransition {
  switch (action) {
    case "approve":
      return current === "PENDING"
        ? "VERIFIED"
        : invalidTransition(current, action);
    case "reject":
      return current === "PENDING"
        ? "REJECTED"
        : invalidTransition(current, action);
    case "resubmit":
      return current === "REJECTED"
        ? "PENDING"
        : invalidTransition(current, action);
    case "suspend":
      return current === "PENDING" || current === "VERIFIED"
        ? "SUSPENDED"
        : invalidTransition(current, action);
    case "reactivate":
      if (
        current === "SUSPENDED" &&
        (statusBeforeSuspension === "PENDING" ||
          statusBeforeSuspension === "VERIFIED")
      ) {
        return statusBeforeSuspension;
      }
      return invalidTransition(current, action);
    default:
      return invalidTransition(current, String(action));
  }
}
