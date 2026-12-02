import {
  PolicyIncompleteError,
  validatePolicyVersionCompleteness,
} from "../../domain/policy-version.ts";
import type { PolicyVersion } from "../../domain/policy-version.ts";
import type { MatchingTx } from "./client.ts";
import { toIso } from "./geo-query.ts";

/** What a Platform_Admin supplies. Every value is Product Owner policy, never defaulted here (FR-055). */
export type NewPolicyVersion = Omit<
  PolicyVersion,
  "id" | "createdAt" | "isActive"
> & {
  readonly createdByUserId: string;
};

/** A stored policy version with its audit-relevant activation fields (FR-052, FR-056). */
export interface StoredPolicyVersion extends PolicyVersion {
  readonly createdByUserId: string;
  /** ISO 8601 UTC. Set the first time the version is activated, kept afterwards. */
  readonly activatedAt?: string;
  readonly activatedByUserId?: string;
}

export interface ActivationResult {
  readonly policy: StoredPolicyVersion;
  /** False when the version was already active (idempotent no-op, NFR-006). */
  readonly changed: boolean;
  /** The version that was active before this call and is now inactive. Absent when none was. */
  readonly previousActiveId?: string;
}

interface PolicyRow {
  id: string;
  is_active: boolean;
  eligibility_parameters: unknown;
  scoring_weights: unknown;
  tie_breakers: unknown;
  reason_code_catalog: unknown;
  created_at: Date | string;
  created_by_user_id: string;
  activated_at: Date | string | null;
  activated_by_user_id: string | null;
}

/** Fixed key of the transaction-scoped advisory lock that serializes activations. */
const ACTIVATION_LOCK_KEY = "matching.policy_version.activation";

function toStored(row: PolicyRow): StoredPolicyVersion {
  // The JSON shapes were validated by validatePolicyVersionCompleteness before they were stored, and the
  // table CHECK constraint fixes their top-level JSON type, so these casts only name the stored shape.
  return {
    id: row.id,
    createdAt: toIso(row.created_at),
    isActive: row.is_active,
    eligibilityParameters:
      row.eligibility_parameters as PolicyVersion["eligibilityParameters"],
    scoringWeights: row.scoring_weights as PolicyVersion["scoringWeights"],
    tieBreakers: row.tie_breakers as PolicyVersion["tieBreakers"],
    reasonCodeCatalog:
      row.reason_code_catalog as PolicyVersion["reasonCodeCatalog"],
    createdByUserId: row.created_by_user_id,
    ...(row.activated_at === null
      ? {}
      : { activatedAt: toIso(row.activated_at) }),
    ...(row.activated_by_user_id === null
      ? {}
      : { activatedByUserId: row.activated_by_user_id }),
  };
}

/** Versioned matching policy (FR-050 to FR-056). Rows are immutable except for the activation fields. */
export class PolicyVersionRepository {
  private readonly tx: MatchingTx;

  constructor(tx: MatchingTx) {
    this.tx = tx;
  }

  /**
   * Stores a new inactive version.
   * @throws PolicyIncompleteError when a required parameter is missing (FR-055). The caller maps it to
   *   POLICY_VERSION_INCOMPLETE (422). Nothing is written in that case.
   */
  async create(input: NewPolicyVersion): Promise<StoredPolicyVersion> {
    const missing = validatePolicyVersionCompleteness(input);
    if (missing.length > 0) throw new PolicyIncompleteError(missing);
    const rows = await this.tx.$queryRaw<PolicyRow[]>`
      INSERT INTO "matching"."policy_version"
        ("eligibility_parameters", "scoring_weights", "tie_breakers", "reason_code_catalog", "created_by_user_id")
      VALUES (${JSON.stringify(input.eligibilityParameters)}::jsonb, ${JSON.stringify(input.scoringWeights)}::jsonb,
              ${JSON.stringify(input.tieBreakers)}::jsonb, ${JSON.stringify(input.reasonCodeCatalog)}::jsonb,
              ${input.createdByUserId})
      RETURNING "id"::text AS "id", "is_active", "eligibility_parameters", "scoring_weights", "tie_breakers",
                "reason_code_catalog", "created_at", "created_by_user_id", "activated_at", "activated_by_user_id"`;
    return toStored(rows[0] as PolicyRow);
  }

  async findById(id: string): Promise<StoredPolicyVersion | undefined> {
    const rows = await this.tx.$queryRaw<PolicyRow[]>`
      SELECT "id"::text AS "id", "is_active", "eligibility_parameters", "scoring_weights", "tie_breakers",
             "reason_code_catalog", "created_at", "created_by_user_id", "activated_at", "activated_by_user_id"
        FROM "matching"."policy_version" WHERE "id" = ${id}::uuid`;
    const row = rows[0];
    return row === undefined ? undefined : toStored(row);
  }

  /**
   * The Active_Policy_Version, or undefined when none is active. Never a guessed default: the caller fails
   * closed with POLICY_NOT_CONFIGURED (FR-054).
   */
  async findActive(): Promise<StoredPolicyVersion | undefined> {
    const rows = await this.tx.$queryRaw<PolicyRow[]>`
      SELECT "id"::text AS "id", "is_active", "eligibility_parameters", "scoring_weights", "tie_breakers",
             "reason_code_catalog", "created_at", "created_by_user_id", "activated_at", "activated_by_user_id"
        FROM "matching"."policy_version" WHERE "is_active"`;
    const row = rows[0];
    return row === undefined ? undefined : toStored(row);
  }

  /** Every version, newest first, with keyset pagination on (created_at, id). Superseded versions stay readable (FR-056). */
  async list(options: {
    readonly limit: number;
    readonly before?: { readonly createdAt: Date; readonly id: string };
  }): Promise<readonly StoredPolicyVersion[]> {
    if (!Number.isInteger(options.limit) || options.limit < 1) {
      throw new RangeError("limit must be a positive integer");
    }
    const beforeAt = options.before?.createdAt ?? null;
    const beforeId = options.before?.id ?? null;
    const rows = await this.tx.$queryRaw<PolicyRow[]>`
      SELECT "id"::text AS "id", "is_active", "eligibility_parameters", "scoring_weights", "tie_breakers",
             "reason_code_catalog", "created_at", "created_by_user_id", "activated_at", "activated_by_user_id"
        FROM "matching"."policy_version"
       WHERE (${beforeAt}::timestamptz IS NULL
              OR ("created_at", "id") < (${beforeAt}::timestamptz, ${beforeId}::uuid))
       ORDER BY "created_at" DESC, "id" DESC
       LIMIT ${options.limit}`;
    return rows.map(toStored);
  }

  /**
   * Makes `id` the only active version (FR-051, FR-052). Runs on the unit-of-work transaction.
   * A transaction-scoped advisory lock serializes concurrent activations, so each one completes in turn,
   * the last to commit wins, and exactly one row stays active. The partial unique index
   * `policy_version_single_active` is the backstop. Activating the already-active version changes nothing
   * (NFR-006). Returns undefined when `id` does not exist (the caller maps it to POLICY_VERSION_NOT_FOUND).
   */
  async activate(
    id: string,
    actorUserId: string,
    at: Date = new Date(),
  ): Promise<ActivationResult | undefined> {
    await this.tx
      .$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${ACTIVATION_LOCK_KEY}))::text AS "locked"`;
    const target = await this.tx.$queryRaw<{ is_active: boolean }[]>`
      SELECT "is_active" FROM "matching"."policy_version" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const targetRow = target[0];
    if (targetRow === undefined) return undefined;
    if (targetRow.is_active) {
      const current = await this.findById(id);
      return { policy: current as StoredPolicyVersion, changed: false };
    }
    const previous = await this.tx.$queryRaw<{ id: string }[]>`
      UPDATE "matching"."policy_version" SET "is_active" = false
       WHERE "is_active" RETURNING "id"::text AS "id"`;
    await this.tx.$queryRaw`
      UPDATE "matching"."policy_version"
         SET "is_active" = true, "activated_at" = ${at.toISOString()}::timestamptz,
             "activated_by_user_id" = ${actorUserId}
       WHERE "id" = ${id}::uuid RETURNING "id"::text AS "id"`;
    const activated = (await this.findById(id)) as StoredPolicyVersion;
    const previousActiveId = previous[0]?.id;
    return {
      policy: activated,
      changed: true,
      ...(previousActiveId === undefined ? {} : { previousActiveId }),
    };
  }
}
