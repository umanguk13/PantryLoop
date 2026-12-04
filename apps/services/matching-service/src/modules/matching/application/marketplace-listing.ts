import type { EligibilityResult } from "../domain/eligibility.ts";
import type { PolicyVersion } from "../domain/policy-version.ts";
import type { MatchExplanationEntry } from "../domain/scoring.ts";
import type { ScoreResult } from "../domain/scoring.ts";
import type { EligibilityReasonCode } from "../domain/snapshot-types.ts";
import type { DonationProjectionRecord } from "../infrastructure/prisma/donation-projection.repository.ts";

/**
 * The only shape a donation takes in a public response (FR-017, PRV-001, PRV-002). It is built field by
 * field from the projection, never by spreading it, so a column added to the projection later cannot reach a
 * client by accident. Coordinates are the projection's approximate values, passed through unchanged.
 */
export interface MarketplaceListing {
  readonly donationId: string;
  readonly categoryCode: string;
  readonly quantity: number;
  readonly unit: string;
  readonly collectionDeadline: string;
  readonly pickupWindow: { readonly from: string; readonly to: string };
  readonly handlingStorageTags: readonly string[];
  readonly approxLocation: { readonly lat: number; readonly lng: number };
}

export function toMarketplaceListing(
  donation: DonationProjectionRecord,
): MarketplaceListing {
  return {
    donationId: donation.donationId,
    categoryCode: donation.categoryCode,
    quantity: donation.quantity,
    unit: donation.unit,
    collectionDeadline: donation.collectionDeadline,
    pickupWindow: {
      from: donation.pickupWindow.from,
      to: donation.pickupWindow.to,
    },
    handlingStorageTags: [...donation.handlingStorageTags],
    approxLocation: { lat: donation.approxLat, lng: donation.approxLng },
  };
}

/** True when the donation is shown in the marketplace: PUBLISHED with a future deadline (A-02). */
export const isReservableProjection = (
  donation: DonationProjectionRecord,
  now: Date,
): boolean =>
  donation.listingStatus === "PUBLISHED" &&
  Date.parse(donation.collectionDeadline) > now.getTime();

export interface EligibilityView {
  readonly status: EligibilityResult["status"];
  readonly failedChecks: readonly EligibilityReasonCode[];
  /** Display text of each failed check, from the policy's reason-code catalog. */
  readonly reasons: readonly {
    readonly code: EligibilityReasonCode;
    readonly text: string;
  }[];
}

export function toEligibilityView(
  result: EligibilityResult,
  policy: PolicyVersion,
): EligibilityView {
  return {
    status: result.status,
    failedChecks: [...result.failedChecks],
    reasons: result.failedChecks.map((code) => ({
      code,
      text: policy.reasonCodeCatalog[code],
    })),
  };
}

export interface ScoreView {
  readonly score: number;
  readonly policyVersionId: string;
  readonly explanation: readonly MatchExplanationEntry[];
}

export function toScoreView(score: ScoreResult): ScoreView {
  return {
    score: score.score,
    policyVersionId: score.policyVersionId,
    explanation: score.explanation.map((entry) => ({
      factor: entry.factor,
      contribution: entry.contribution,
      description: entry.description,
    })),
  };
}
