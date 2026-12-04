/**
 * Row lock on the organization (FR-053). Member changes that can remove an Admin_Role member take
 * `SELECT ... FOR UPDATE` on the organization row first, so two concurrent demotions, removals or
 * leaves of the last two admins run one after the other and the second sees the first's result.
 * The row is also the source of the organization type and status checked under the lock.
 */
import { Prisma } from "../../../../generated/prisma/client.ts";
import type { Transaction } from "@pantryloop/backend-common";
import type { OrganizationStatus } from "../../domain/organization-status.ts";
import type { OrganizationType } from "../../domain/role-compatibility.ts";
import type { PrismaTransaction } from "./unit-of-work.ts";

export interface LockedOrganization {
  readonly organizationType: OrganizationType;
  readonly status: OrganizationStatus;
}

/** Locks the organization row for the rest of the transaction. Null when it does not exist. */
export async function lockOrganizationForUpdate(
  tx: Transaction,
  organizationId: string,
): Promise<LockedOrganization | null> {
  const rows = await (tx as PrismaTransaction).client.$queryRaw<
    Array<{ organization_type: OrganizationType; status: OrganizationStatus }>
  >(Prisma.sql`
    SELECT "organization_type"::text AS "organization_type", "status"::text AS "status"
    FROM "organization"
    WHERE "id" = ${organizationId}::uuid
    FOR UPDATE`);
  const row = rows[0];
  return row === undefined
    ? null
    : { organizationType: row.organization_type, status: row.status };
}
