import { ELIGIBILITY_REASON_CODES } from "./snapshot-types.ts";
import type { EligibilityReasonCode } from "./snapshot-types.ts";

/**
 * Versioned business policy (design.md, "Policy version"). Every value here is
 * supplied by the Product Owner (OD-01 to OD-09). This module never supplies a
 * default for any of them.
 */
export interface PolicyVersion {
  readonly id: string;
  readonly createdAt: string;
  readonly isActive: boolean;
  readonly eligibilityParameters: {
    readonly acceptedCategoryCodes: readonly string[]; // OD-01
    readonly serviceAreaRule: { readonly maxRadiusMeters: number }; // OD-02
    readonly capacityComparisonRule: "UNIT_EXACT"; // OD-03
    readonly handlingStorageMapping: Readonly<
      Record<string, readonly string[]>
    >; // OD-04
    readonly readinessRequiresFlag: boolean; // OD-05
    readonly minimumLeadTimeSeconds: number; // OD-06
  };
  readonly scoringWeights: Readonly<Record<string, number>>; // OD-08, OD-09
  readonly tieBreakers: readonly {
    readonly field: string;
    readonly direction: "ASC" | "DESC";
  }[]; // OD-07
  readonly reasonCodeCatalog: Readonly<Record<EligibilityReasonCode, string>>;
}

/**
 * Thrown by pure domain functions when the supplied PolicyVersion lacks a value
 * they need. Callers map it to `POLICY_NOT_CONFIGURED` (503) on a read or
 * evaluation path. Policy creation maps the result of
 * `validatePolicyVersionCompleteness` to `POLICY_VERSION_INCOMPLETE` (422).
 * Carries field paths only, never values.
 */
export class PolicyIncompleteError extends Error {
  readonly missingFields: readonly string[];
  constructor(missingFields: readonly string[]) {
    super(`Policy version is incomplete: ${missingFields.join(", ")}`);
    this.name = "PolicyIncompleteError";
    this.missingFields = missingFields;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isStringList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every(isNonEmptyString);

/**
 * Pure. Returns the paths of every required field that is missing or malformed
 * in a candidate policy payload (FR-055), in a fixed order. An empty list means
 * the payload is complete. `id`, `createdAt` and `isActive` are assigned by the
 * store, so they are not checked here.
 *
 * Rules: `acceptedCategoryCodes` and `scoringWeights` must be non-empty,
 * weights finite and not negative with a positive sum, `tieBreakers` must be an
 * array (empty is valid, OD-07), and the reason-code catalog needs text for
 * every reason code.
 */
export function validatePolicyVersionCompleteness(
  candidate: unknown,
): readonly string[] {
  const missing: string[] = [];
  const root = isRecord(candidate) ? candidate : {};

  const params = root["eligibilityParameters"];
  const p = "eligibilityParameters";
  if (!isRecord(params)) {
    missing.push(
      `${p}.acceptedCategoryCodes`,
      `${p}.serviceAreaRule.maxRadiusMeters`,
      `${p}.capacityComparisonRule`,
      `${p}.handlingStorageMapping`,
      `${p}.readinessRequiresFlag`,
      `${p}.minimumLeadTimeSeconds`,
    );
  } else {
    const categories = params["acceptedCategoryCodes"];
    if (!isStringList(categories) || categories.length === 0) {
      missing.push(`${p}.acceptedCategoryCodes`);
    }
    const rule = params["serviceAreaRule"];
    if (
      !isRecord(rule) ||
      !isFiniteNumber(rule["maxRadiusMeters"]) ||
      rule["maxRadiusMeters"] <= 0
    ) {
      missing.push(`${p}.serviceAreaRule.maxRadiusMeters`);
    }
    if (params["capacityComparisonRule"] !== "UNIT_EXACT") {
      missing.push(`${p}.capacityComparisonRule`);
    }
    const mapping = params["handlingStorageMapping"];
    if (
      !isRecord(mapping) ||
      !Object.values(mapping).every((codes) => isStringList(codes))
    ) {
      missing.push(`${p}.handlingStorageMapping`);
    }
    if (typeof params["readinessRequiresFlag"] !== "boolean") {
      missing.push(`${p}.readinessRequiresFlag`);
    }
    const lead = params["minimumLeadTimeSeconds"];
    if (!isFiniteNumber(lead) || lead < 0) {
      missing.push(`${p}.minimumLeadTimeSeconds`);
    }
  }

  const weights = root["scoringWeights"];
  if (!isRecord(weights) || Object.keys(weights).length === 0) {
    missing.push("scoringWeights");
  } else {
    const entries = Object.entries(weights);
    for (const [factor, weight] of entries) {
      if (!isFiniteNumber(weight) || weight < 0) {
        missing.push(`scoringWeights.${factor}`);
      }
    }
    const total = entries.reduce(
      (sum, [, weight]) =>
        sum + (isFiniteNumber(weight) && weight > 0 ? weight : 0),
      0,
    );
    if (
      total <= 0 &&
      !missing.some((path) => path.startsWith("scoringWeights"))
    ) {
      missing.push("scoringWeights");
    }
  }

  const tieBreakers = root["tieBreakers"];
  if (!Array.isArray(tieBreakers)) {
    missing.push("tieBreakers");
  } else {
    tieBreakers.forEach((entry: unknown, index) => {
      if (!isRecord(entry) || !isNonEmptyString(entry["field"])) {
        missing.push(`tieBreakers[${index}].field`);
      }
      if (
        !isRecord(entry) ||
        (entry["direction"] !== "ASC" && entry["direction"] !== "DESC")
      ) {
        missing.push(`tieBreakers[${index}].direction`);
      }
    });
  }

  const catalog = root["reasonCodeCatalog"];
  for (const code of ELIGIBILITY_REASON_CODES) {
    if (!isRecord(catalog) || !isNonEmptyString(catalog[code])) {
      missing.push(`reasonCodeCatalog.${code}`);
    }
  }

  return missing;
}

/**
 * Pure. Throws `PolicyIncompleteError` when the policy has a missing or malformed
 * field under one of the given top-level sections.
 */
export function assertPolicySections(
  policy: unknown,
  sections: readonly (
    "eligibilityParameters" | "scoringWeights" | "tieBreakers"
  )[],
): void {
  const missing = validatePolicyVersionCompleteness(policy).filter((path) =>
    sections.some(
      (section) =>
        path === section ||
        path.startsWith(`${section}.`) ||
        path.startsWith(`${section}[`),
    ),
  );
  if (missing.length > 0) throw new PolicyIncompleteError(missing);
}
