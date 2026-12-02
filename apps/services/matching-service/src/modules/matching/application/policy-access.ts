import { PolicyIncompleteError } from "../domain/policy-version.ts";
import type { StoredPolicyVersion } from "../infrastructure/prisma/policy-version.repository.ts";
import {
  policyNotConfigured,
  policyVersionNotFound,
} from "../presentation/errors.ts";
import type { MatchingStoreContext } from "./ports/matching-store.ts";

/**
 * The Active_Policy_Version, or POLICY_NOT_CONFIGURED (503) when none is active (FR-054). There is no
 * fallback: a missing policy never turns into an invented weight or distance rule.
 */
export async function requireActivePolicy(
  ctx: MatchingStoreContext,
): Promise<StoredPolicyVersion> {
  const policy = await ctx.repositories.policyVersions.findActive();
  if (policy === undefined) throw policyNotConfigured();
  return policy;
}

/** A named policy version, or POLICY_VERSION_NOT_FOUND (404) (FR-053). */
export async function requirePolicyById(
  ctx: MatchingStoreContext,
  id: string,
): Promise<StoredPolicyVersion> {
  const policy = await ctx.repositories.policyVersions.findById(id);
  if (policy === undefined) throw policyVersionNotFound();
  return policy;
}

/**
 * Runs a pure domain call. A policy that lacks a value the domain needs (`PolicyIncompleteError`) becomes
 * POLICY_NOT_CONFIGURED (503) on a read or evaluation path, as the domain documents. Field paths are not
 * returned on these paths.
 */
export function withPolicyGuard<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof PolicyIncompleteError) throw policyNotConfigured();
    throw error;
  }
}
