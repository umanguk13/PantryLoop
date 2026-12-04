import {
  PolicyIncompleteError,
  validatePolicyVersionCompleteness,
} from "../domain/policy-version.ts";
import type { PolicyVersion } from "../domain/policy-version.ts";
import { SUPPORTED_SCORING_FACTORS } from "../domain/scoring.ts";
import type { MatchingPolicyCatalogConfig } from "../infrastructure/policy/policy-catalog-port.ts";
import type {
  NewPolicyVersion,
  StoredPolicyVersion,
} from "../infrastructure/prisma/policy-version.repository.ts";
import {
  policyVersionIncomplete,
  policyVersionNotFound,
} from "../presentation/errors.ts";
import {
  decodeTimestampIdCursor,
  encodeCursor,
  resolvePageLimit,
} from "./pagination.ts";
import { requirePolicyById } from "./policy-access.ts";
import type { MatchingStore } from "./ports/matching-store.ts";

/**
 * Policy version management for Platform_Admin (FR-050 to FR-056). Every value in a policy is supplied by
 * the Product Owner through this API. Nothing here invents a default.
 */
export interface ManagePolicyDeps {
  readonly store: MatchingStore;
  readonly catalog: MatchingPolicyCatalogConfig;
  /** Injected for tests. */
  readonly now?: () => Date;
}

export interface PolicyActor {
  readonly userId: string;
}

/** What a Platform_Admin reads. Weights are visible to admins only (OD-13). */
export interface PolicyVersionView extends PolicyVersion {
  readonly createdByUserId: string;
  readonly activatedAt?: string;
  readonly activatedByUserId?: string;
}

export function toPolicyVersionView(
  policy: StoredPolicyVersion,
): PolicyVersionView {
  return {
    id: policy.id,
    createdAt: policy.createdAt,
    isActive: policy.isActive,
    eligibilityParameters: policy.eligibilityParameters,
    scoringWeights: policy.scoringWeights,
    tieBreakers: policy.tieBreakers,
    reasonCodeCatalog: policy.reasonCodeCatalog,
    createdByUserId: policy.createdByUserId,
    ...(policy.activatedAt !== undefined && {
      activatedAt: policy.activatedAt,
    }),
    ...(policy.activatedByUserId !== undefined && {
      activatedByUserId: policy.activatedByUserId,
    }),
  };
}

export interface PolicyVersionPage {
  readonly items: readonly PolicyVersionView[];
  readonly nextCursor: string | null;
}

/** Newest first. Superseded versions stay readable (FR-056). */
export async function listPolicyVersions(
  deps: ManagePolicyDeps,
  input: { readonly cursor?: string; readonly limit?: number },
): Promise<PolicyVersionPage> {
  const limit = resolvePageLimit(input.limit, deps.catalog);
  const before =
    input.cursor === undefined
      ? undefined
      : decodeTimestampIdCursor(input.cursor);
  return deps.store.run(async (ctx) => {
    const rows = await ctx.repositories.policyVersions.list({
      limit: limit + 1,
      ...(before !== undefined && {
        before: { createdAt: before.at, id: before.id },
      }),
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toPolicyVersionView),
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeCursor([last.createdAt, last.id])
          : null,
    };
  });
}

export async function getPolicyVersion(
  deps: ManagePolicyDeps,
  id: string,
): Promise<PolicyVersionView> {
  return deps.store.run(async (ctx) =>
    toPolicyVersionView(await requirePolicyById(ctx, id)),
  );
}

/** The four policy sections as submitted. Their content is checked by `validatePolicyVersionCompleteness`. */
export interface NewPolicyInput {
  readonly eligibilityParameters?: unknown;
  readonly scoringWeights?: unknown;
  readonly tieBreakers?: unknown;
  readonly reasonCodeCatalog?: unknown;
}

/**
 * Field paths that make a candidate unusable: everything `validatePolicyVersionCompleteness` reports, plus
 * every scoring weight whose factor name `scoreMatch` cannot compute. Such a policy would fail every
 * scored read once active, so it is refused at creation instead (FR-055).
 */
function missingFieldsOf(candidate: NewPolicyInput): readonly string[] {
  const missing = [...validatePolicyVersionCompleteness(candidate)];
  const weights = candidate.scoringWeights;
  if (
    typeof weights === "object" &&
    weights !== null &&
    !Array.isArray(weights)
  ) {
    for (const name of Object.keys(weights)) {
      const path = `scoringWeights.${name}`;
      if (
        !SUPPORTED_SCORING_FACTORS.includes(name) &&
        !missing.includes(path)
      ) {
        missing.push(path);
      }
    }
  }
  return missing;
}

/**
 * Creates an inactive policy version (FR-050, FR-055). A candidate missing a required parameter is refused
 * with POLICY_VERSION_INCOMPLETE (422) before anything is written (AC-019). Audited as an admin action.
 */
export async function createPolicyVersion(
  deps: ManagePolicyDeps,
  actor: PolicyActor,
  input: NewPolicyInput,
): Promise<PolicyVersionView> {
  const missing = missingFieldsOf(input);
  if (missing.length > 0) throw policyVersionIncomplete(missing);
  return deps.store.run(async (ctx) => {
    let created: StoredPolicyVersion;
    try {
      created = await ctx.repositories.policyVersions.create({
        ...(input as Omit<NewPolicyVersion, "createdByUserId">),
        createdByUserId: actor.userId,
      });
    } catch (error) {
      if (error instanceof PolicyIncompleteError) {
        throw policyVersionIncomplete(error.missingFields);
      }
      throw error;
    }
    await ctx.audit.record({
      actor: actor.userId,
      action: "POLICY_VERSION_CREATED",
      resource: `policy_version:${created.id}`,
      outcome: "SUCCESS",
      metadata: { policyVersionId: created.id },
    });
    return toPolicyVersionView(created);
  });
}

export interface ActivationOutcome {
  readonly policy: PolicyVersionView;
  /** False when the version was already active (idempotent no-op, NFR-006). */
  readonly changed: boolean;
}

/**
 * Makes a version the Active_Policy_Version at once, without a restart (FR-052). Activating the version
 * that is already active changes nothing and writes no audit row (NFR-006). The repository serializes
 * concurrent activations, so exactly one version stays active.
 */
export async function activatePolicyVersion(
  deps: ManagePolicyDeps,
  actor: PolicyActor,
  id: string,
): Promise<ActivationOutcome> {
  const at = (deps.now ?? (() => new Date()))();
  return deps.store.run(async (ctx) => {
    const result = await ctx.repositories.policyVersions.activate(
      id,
      actor.userId,
      at,
    );
    if (result === undefined) throw policyVersionNotFound();
    if (result.changed) {
      await ctx.audit.record({
        actor: actor.userId,
        action: "POLICY_VERSION_ACTIVATED",
        resource: `policy_version:${result.policy.id}`,
        outcome: "SUCCESS",
        metadata: {
          policyVersionId: result.policy.id,
          previousPolicyVersionId: result.previousActiveId ?? null,
        },
      });
    }
    return {
      policy: toPolicyVersionView(result.policy),
      changed: result.changed,
    };
  });
}
