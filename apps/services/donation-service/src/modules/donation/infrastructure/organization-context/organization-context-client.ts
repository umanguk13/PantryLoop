export type DonorRole = "DONOR_ADMIN" | "DONOR_STAFF";

export type OrganizationStatus =
  "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";

export type MembershipCheckResult =
  | {
      readonly active: true;
      readonly role: DonorRole;
      readonly organizationStatus: OrganizationStatus;
    }
  | { readonly active: false };

/**
 * Port to Organization_Service (PL-003 Internal_API).
 * FR-106, FR-112: live membership check, never cached.
 * FR-113: when the dependency fails or times out, implementations reject with
 * the AppError `UPSTREAM_UNAVAILABLE` (503). There is no cached fallback.
 */
export interface OrganizationContextClient {
  checkMembership(
    userId: string,
    organizationId: string,
  ): Promise<MembershipCheckResult>;
}
