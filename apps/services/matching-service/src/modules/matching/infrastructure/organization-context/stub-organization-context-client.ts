import { upstreamUnavailable } from "../../presentation/errors.ts";
import type {
  OrganizationContextClient,
  OrganizationMembershipSnapshot,
  SnapshotAccountStatus,
  SnapshotMembership,
  SnapshotOrganizationStatus,
  SnapshotOrganizationType,
} from "./organization-context-client.ts";

/**
 * In-memory test double of Organization_Service's membership snapshot. Reads the fixture on every call (no
 * caching). Like the real endpoint, an unknown user is an active account with no memberships.
 */
export class StubOrganizationContextClient implements OrganizationContextClient {
  private readonly accounts = new Map<
    string,
    {
      accountStatus: SnapshotAccountStatus;
      platformAdmin: boolean;
      memberships: Map<string, SnapshotMembership>;
    }
  >();
  private unavailable = false;
  /** Every user id this stub was asked about, for assertions. */
  readonly requestedUserIds: string[] = [];

  private account(userId: string) {
    let found = this.accounts.get(userId);
    if (found === undefined) {
      found = {
        accountStatus: "ACTIVE",
        platformAdmin: false,
        memberships: new Map(),
      };
      this.accounts.set(userId, found);
    }
    return found;
  }

  setAccountStatus(userId: string, status: SnapshotAccountStatus): void {
    this.account(userId).accountStatus = status;
  }

  setPlatformAdmin(userId: string, isAdmin = true): void {
    this.account(userId).platformAdmin = isAdmin;
  }

  /** Adds or replaces an active membership. Defaults describe an NGO member of a VERIFIED NGO. */
  setMembership(
    userId: string,
    organizationId: string,
    options: {
      readonly organizationType?: SnapshotOrganizationType;
      readonly role?: string;
      readonly organizationStatus?: SnapshotOrganizationStatus;
    } = {},
  ): void {
    this.account(userId).memberships.set(organizationId, {
      organizationId,
      organizationType: options.organizationType ?? "NGO",
      role: options.role ?? "NGO_ADMIN",
      organizationStatus: options.organizationStatus ?? "VERIFIED",
    });
  }

  removeMembership(userId: string, organizationId: string): void {
    this.account(userId).memberships.delete(organizationId);
  }

  /** Simulates Organization_Service being down. */
  setUnavailable(unavailable: boolean): void {
    this.unavailable = unavailable;
  }

  getMembershipSnapshot(
    userId: string,
  ): Promise<OrganizationMembershipSnapshot> {
    this.requestedUserIds.push(userId);
    if (this.unavailable) return Promise.reject(upstreamUnavailable());
    const account = this.account(userId);
    return Promise.resolve({
      accountStatus: account.accountStatus,
      platformRoles: account.platformAdmin ? ["PLATFORM_ADMIN"] : [],
      memberships: [...account.memberships.values()],
    });
  }
}
