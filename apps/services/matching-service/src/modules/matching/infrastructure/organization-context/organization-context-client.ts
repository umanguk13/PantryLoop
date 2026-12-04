/**
 * Port to Organization_Service's Internal_API (PL-003): the membership snapshot of one user,
 * `GET /internal/v1/users/{userId}/membership-snapshot`. It is read live and never cached, so a removed
 * membership or a disabled account shows on the next call (SEC-002).
 *
 * When the dependency fails or times out, implementations reject with the `UPSTREAM_UNAVAILABLE` AppError
 * (503). There is no cached fallback, so the request fails closed.
 */
export type SnapshotAccountStatus = "ACTIVE" | "DISABLED";
export type SnapshotOrganizationType = "DONOR" | "NGO" | "DELIVERY_PARTNER";
export type SnapshotOrganizationStatus =
  "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";

export interface SnapshotMembership {
  readonly organizationId: string;
  readonly organizationType: SnapshotOrganizationType;
  readonly role: string;
  readonly organizationStatus: SnapshotOrganizationStatus;
}

/** Only the fields Matching needs. The snapshot carries no contact or address data. */
export interface OrganizationMembershipSnapshot {
  readonly accountStatus: SnapshotAccountStatus;
  readonly platformRoles: readonly "PLATFORM_ADMIN"[];
  readonly memberships: readonly SnapshotMembership[];
}

export interface OrganizationContextClient {
  getMembershipSnapshot(
    userId: string,
  ): Promise<OrganizationMembershipSnapshot>;
}
