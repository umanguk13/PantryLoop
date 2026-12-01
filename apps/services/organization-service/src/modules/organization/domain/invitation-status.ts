/**
 * Invitation status machine (FR-044, FR-046..FR-049).
 * Pure, no I/O, never throws. Only a PENDING invitation can change state.
 */
import { invalidTransition } from "./invalid-transition.ts";
import type { InvalidTransition } from "./invalid-transition.ts";

export const INVITATION_STATUSES = [
  "PENDING",
  "ACCEPTED",
  "REVOKED",
  "EXPIRED",
] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export type InvitationAction = "accept" | "revoke" | "expire";

export function nextInvitationStatus(
  current: InvitationStatus,
  action: InvitationAction,
): InvitationStatus | InvalidTransition {
  if (current !== "PENDING") {
    return invalidTransition(current, action);
  }
  switch (action) {
    case "accept":
      return "ACCEPTED";
    case "revoke":
      return "REVOKED";
    case "expire":
      return "EXPIRED";
    default:
      return invalidTransition(current, String(action));
  }
}
