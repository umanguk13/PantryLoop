import { upstreamUnavailable } from "../../presentation/errors.ts";
import type {
  MembershipCheckResult,
  OrganizationContextClient,
} from "./organization-context-client.ts";

/**
 * In-memory test double. Used by every automated test until PL-003's real
 * endpoint is reachable. Reads the fixture on every call (no caching).
 */
export class StubOrganizationContextClient implements OrganizationContextClient {
  private readonly memberships = new Map<string, MembershipCheckResult>();
  private unavailable = false;

  private static key(userId: string, organizationId: string): string {
    return `${organizationId}:${userId}`;
  }

  setMembership(
    userId: string,
    organizationId: string,
    result: MembershipCheckResult,
  ): void {
    this.memberships.set(
      StubOrganizationContextClient.key(userId, organizationId),
      result,
    );
  }

  removeMembership(userId: string, organizationId: string): void {
    this.memberships.delete(
      StubOrganizationContextClient.key(userId, organizationId),
    );
  }

  /** Simulates Organization_Service being down. */
  setUnavailable(unavailable: boolean): void {
    this.unavailable = unavailable;
  }

  checkMembership(
    userId: string,
    organizationId: string,
  ): Promise<MembershipCheckResult> {
    if (this.unavailable) {
      return Promise.reject(upstreamUnavailable());
    }
    const found = this.memberships.get(
      StubOrganizationContextClient.key(userId, organizationId),
    );
    return Promise.resolve(found ?? { active: false });
  }
}
