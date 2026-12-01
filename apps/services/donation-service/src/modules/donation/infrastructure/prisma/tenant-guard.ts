import type { Prisma } from "./generated/client.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";

/**
 * The transaction client every repository runs on. Repositories never open their own transaction: the
 * unit of work gives them the transaction client, so their writes share one commit with audit and outbox.
 */
export type DonationTx = Prisma.TransactionClient;

/** Filter that restricts a `donation` query to the caller's own organization (SEC-003, FR-100). */
export function ownedDonationWhere(
  scope: TenantScope,
  donationId: string,
): Prisma.DonationWhereInput {
  return { id: donationId, donorOrganizationId: scope.organizationId };
}

/**
 * True when the donation exists and belongs to the scope's organization. Child-table writes call this
 * first, so a foreign or unknown donation id behaves the same: nothing is written and nothing is revealed.
 */
export async function ownsDonation(
  tx: DonationTx,
  scope: TenantScope,
  donationId: string,
): Promise<boolean> {
  const count = await tx.donation.count({
    where: ownedDonationWhere(scope, donationId),
  });
  return count > 0;
}
