/**
 * Port for the caller's NGO standing, read from Matching's own `NgoProjection`
 * (FR-018, SEC-002). The projection is eventually consistent and is used only
 * to gate marketplace and recommendation reads. It never authorizes a state
 * change elsewhere (architecture.md, Projection consistency).
 */

export type NgoVerificationStatus =
  "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";

/** What the gate needs about one organization. It carries no contact or address data. */
export interface NgoMembershipView {
  readonly organizationId: string;
  readonly verificationStatus: NgoVerificationStatus;
}

export interface NgoProjectionReader {
  /**
   * The caller's active membership in `organizationId` joined with that NGO's
   * projected verification status. Resolves `undefined` when the user has no
   * active membership in the organization or the organization has no
   * projection row yet. Both cases are treated as "not a member of a VERIFIED
   * NGO". Rejects when the data source is unavailable.
   *
   * The caller passes `userId` from the verified token and `organizationId`
   * from the client-supplied active-organization header. An implementation
   * must therefore resolve membership server side and never trust the pair.
   */
  findActiveMembership(
    userId: string,
    organizationId: string,
  ): Promise<NgoMembershipView | undefined>;
}
