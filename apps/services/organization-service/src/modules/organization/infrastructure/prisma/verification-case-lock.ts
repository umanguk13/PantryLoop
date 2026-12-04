/**
 * Row lock on a verification case (FR-081). Submission, start review, approval and rejection take
 * `SELECT ... FOR UPDATE` on the case first, then on the organization (always in that order, so two
 * actions cannot deadlock). Two concurrent decisions then run one after the other, and the second
 * reads the first's result and fails with `INVALID_STATE_TRANSITION`.
 */
import { Prisma } from "../../../../generated/prisma/client.ts";
import type { Transaction } from "@pantryloop/backend-common";
import type { VerificationCaseStatus } from "../../domain/verification-case-status.ts";
import type { PrismaTransaction } from "./unit-of-work.ts";

export interface LockedVerificationCase {
  readonly id: string;
  readonly organizationId: string;
  readonly attemptNumber: number;
  readonly status: VerificationCaseStatus;
  readonly reviewerUserId: string | null;
}

/**
 * Locks the case row for the rest of the transaction. Pass `organizationId` for a tenant action so
 * a case of another organization reads as missing. Null when no such case exists.
 */
export async function lockVerificationCaseForUpdate(
  tx: Transaction,
  caseId: string,
  organizationId?: string,
): Promise<LockedVerificationCase | null> {
  const client = (tx as PrismaTransaction).client;
  const rows = await client.$queryRaw<
    Array<{
      id: string;
      organization_id: string;
      attempt_number: number;
      status: VerificationCaseStatus;
      reviewer_user_id: string | null;
    }>
  >(Prisma.sql`
    SELECT "id"::text AS "id", "organization_id"::text AS "organization_id",
           "attempt_number" AS "attempt_number", "status"::text AS "status",
           "reviewer_user_id" AS "reviewer_user_id"
    FROM "verification_case"
    WHERE "id" = ${caseId}::uuid
      AND (${organizationId ?? null}::uuid IS NULL OR "organization_id" = ${organizationId ?? null}::uuid)
    FOR UPDATE`);
  const row = rows[0];
  return row === undefined
    ? null
    : {
        id: row.id,
        organizationId: row.organization_id,
        attemptNumber: row.attempt_number,
        status: row.status,
        reviewerUserId: row.reviewer_user_id,
      };
}
