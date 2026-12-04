import { z } from "zod";
import type { NewPolicyInput } from "../../application/manage-policy-versions.ts";
import type { RebuildProjectionTarget } from "../../application/ports/rebuild-projection-port.ts";
import { parseInput } from "./parse.ts";

/**
 * Body of `POST /api/v1/match-policies`. Only the top-level shape is checked here: a JSON object with the
 * four known sections. The content of each section is checked by `validatePolicyVersionCompleteness`, so a
 * missing or malformed parameter answers 422 POLICY_VERSION_INCOMPLETE with its field path (FR-055, AC-019),
 * not a generic 400. Unknown top-level keys are rejected.
 */
const createPolicyBodySchema = z.strictObject({
  eligibilityParameters: z.unknown().optional(),
  scoringWeights: z.unknown().optional(),
  tieBreakers: z.unknown().optional(),
  reasonCodeCatalog: z.unknown().optional(),
});

export function parseCreatePolicyBody(body: unknown): NewPolicyInput {
  return parseInput(createPolicyBodySchema, body);
}

/** Query of `POST /api/v1/match-policies/rebuild-projections`. */
const rebuildQuerySchema = z.strictObject({
  target: z.enum(["donation", "organization"]),
});

export function parseRebuildQuery(query: unknown): RebuildProjectionTarget {
  return parseInput(rebuildQuerySchema, query).target;
}
