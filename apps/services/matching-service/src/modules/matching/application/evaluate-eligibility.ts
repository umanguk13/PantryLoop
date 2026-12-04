import { evaluateEligibility } from "../domain/eligibility.ts";
import type { EligibilityResult } from "../domain/eligibility.ts";
import { scoreMatch } from "../domain/scoring.ts";
import type { ScoreResult } from "../domain/scoring.ts";
import type {
  DonationSnapshot,
  OrganizationSnapshot,
} from "../domain/snapshot-types.ts";
import {
  requireActivePolicy,
  requirePolicyById,
  withPolicyGuard,
} from "./policy-access.ts";
import type { MatchingStore } from "./ports/matching-store.ts";

/**
 * Internal `eligibility/evaluate` and `match-policies/active` (FR-020 to FR-026, FR-051, AC-017).
 *
 * Authoritative path for Reservation. It evaluates ONLY the snapshots in the request plus the policy row. It
 * never reads `donation_projection` or `ngo_projection`: of the repositories it receives, it touches only
 * `policyVersions`.
 */
export interface EvaluateEligibilityDeps {
  readonly store: MatchingStore;
  /** Injected for tests. */
  readonly now?: () => Date;
}

export interface EvaluateEligibilityCommand {
  readonly donation: DonationSnapshot;
  readonly organization: OrganizationSnapshot;
  /** Defaults to the Active_Policy_Version (FR-051). A named version must exist (FR-053). */
  readonly policyVersionId?: string;
  readonly includeScore: boolean;
}

export interface EvaluateEligibilityResponse {
  readonly result: EligibilityResult;
  /** Present only if `includeScore` and the result is ELIGIBLE. */
  readonly score?: ScoreResult;
  readonly policyVersionId: string;
}

export async function evaluateEligibilityFromSnapshots(
  deps: EvaluateEligibilityDeps,
  command: EvaluateEligibilityCommand,
): Promise<EvaluateEligibilityResponse> {
  const now = (deps.now ?? (() => new Date()))();
  const policy = await deps.store.run((ctx) =>
    command.policyVersionId === undefined
      ? requireActivePolicy(ctx)
      : requirePolicyById(ctx, command.policyVersionId),
  );
  const result = withPolicyGuard(() =>
    evaluateEligibility(command.donation, command.organization, policy, now),
  );
  const score =
    command.includeScore && result.status === "ELIGIBLE"
      ? withPolicyGuard(() =>
          scoreMatch(command.donation, command.organization, policy, now),
        )
      : undefined;
  return {
    result,
    ...(score !== undefined && { score }),
    policyVersionId: policy.id,
  };
}

/** The id of the Active_Policy_Version, and nothing else about it. */
export async function getActivePolicyId(
  deps: Pick<EvaluateEligibilityDeps, "store">,
): Promise<{ readonly policyVersionId: string }> {
  const policy = await deps.store.run((ctx) => requireActivePolicy(ctx));
  return { policyVersionId: policy.id };
}
