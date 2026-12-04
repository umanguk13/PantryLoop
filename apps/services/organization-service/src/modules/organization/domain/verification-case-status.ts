/**
 * Verification case status machine (FR-070, FR-074, FR-077..FR-079).
 * Pure, no I/O, never throws.
 */
import { invalidTransition } from "./invalid-transition.ts";
import type { InvalidTransition } from "./invalid-transition.ts";

export const VERIFICATION_CASE_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "IN_REVIEW",
  "APPROVED",
  "REJECTED",
] as const;
export type VerificationCaseStatus =
  (typeof VERIFICATION_CASE_STATUSES)[number];

export type VerificationCaseAction =
  "submit" | "startReview" | "approve" | "reject";

/** DRAFT -submit-> SUBMITTED -startReview-> IN_REVIEW -approve/reject-> APPROVED/REJECTED. */
export function nextCaseStatus(
  current: VerificationCaseStatus,
  action: VerificationCaseAction,
): VerificationCaseStatus | InvalidTransition {
  switch (action) {
    case "submit":
      return current === "DRAFT"
        ? "SUBMITTED"
        : invalidTransition(current, action);
    case "startReview":
      return current === "SUBMITTED"
        ? "IN_REVIEW"
        : invalidTransition(current, action);
    case "approve":
      return current === "IN_REVIEW"
        ? "APPROVED"
        : invalidTransition(current, action);
    case "reject":
      return current === "IN_REVIEW"
        ? "REJECTED"
        : invalidTransition(current, action);
    default:
      return invalidTransition(current, String(action));
  }
}
