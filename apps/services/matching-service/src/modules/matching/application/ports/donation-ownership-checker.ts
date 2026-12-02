/**
 * Port for the donor-side check of `GET /api/v1/matches/for-donation/{donationId}` (FR-041, FS-004).
 * Matching's `DonationProjection` carries no owner, so ownership must come from Donation_Service's
 * snapshot (requirements, API route inventory). The real implementation belongs with the Donation snapshot
 * client (A-14). Until it exists, the route fails closed for every caller except a Platform_Admin.
 *
 * Implementations resolve `true` only when `userId` holds an active donor membership, in the organization
 * named by `activeOrganizationId`, that owns the donation. They reject with `UPSTREAM_UNAVAILABLE` when the
 * source is down. `activeOrganizationId` is a client-supplied claim and must be verified, not trusted.
 */
export interface DonationOwnershipChecker {
  isOwner(
    userId: string,
    activeOrganizationId: string | undefined,
    donationId: string,
  ): Promise<boolean>;
}
