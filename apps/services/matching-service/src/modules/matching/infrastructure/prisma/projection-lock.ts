import type { SqlTransaction } from "./unit-of-work.ts";

/**
 * Row locks for the read-modify-write of an event patch (tasks 7.1, 7.2). Events carry only the fields that
 * changed, so the consumer reads the stored row, applies the patch and writes the whole row back. Without a
 * lock, two concurrent events for one aggregate could each patch the same stale row and the second write
 * would drop the first one's fields. `FOR UPDATE` serializes them: the second waits, then reads the committed
 * row. A missing row locks nothing, and the unique key still stops two inserts.
 */
export async function lockDonationProjection(
  tx: SqlTransaction,
  donationId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "donation_id"::text AS "donation_id"
    FROM "matching"."donation_projection"
   WHERE "donation_id" = ${donationId}::uuid FOR UPDATE`;
}

export async function lockNgoProjection(
  tx: SqlTransaction,
  organizationId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "organization_id"::text AS "organization_id"
    FROM "matching"."ngo_projection"
   WHERE "organization_id" = ${organizationId}::uuid FOR UPDATE`;
}
