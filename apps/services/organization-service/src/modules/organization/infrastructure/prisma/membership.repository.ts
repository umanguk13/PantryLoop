/**
 * Membership repository (FR-040 to FR-043, FR-053, FR-067). History rows are append-only (SEC-010).
 *
 * `findActiveForInternal` is the one lookup the tenant resolver uses to BUILD a TenantScope, so it
 * cannot require one. The partial unique index on ACTIVE (organization_id, user_id) enforces FR-042;
 * `add` surfaces a violation as a thrown unique-violation error (see `isUniqueViolation`).
 */
import type { OrganizationStatus } from "../../domain/organization-status.ts";
import type {
  OrganizationRole,
  OrganizationType,
} from "../../domain/role-compatibility.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { Db } from "./repository-support.ts";

export interface MembershipRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly role: OrganizationRole;
  readonly status: "ACTIVE" | "REMOVED";
  readonly createdAt: Date;
}

export interface CallerMembershipRecord {
  readonly membershipId: string;
  readonly organizationId: string;
  readonly role: OrganizationRole;
  readonly organizationType: OrganizationType;
  readonly organizationStatus: OrganizationStatus;
}

export type MembershipHistoryAction = "ROLE_CHANGED" | "REMOVED" | "LEFT";

export interface MembershipHistoryRecord {
  readonly id: string;
  readonly membershipId: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly role: OrganizationRole;
  readonly action: string;
  readonly actorUserId: string;
  readonly occurredAt: Date;
}

const SELECT = {
  id: true,
  organizationId: true,
  userId: true,
  role: true,
  status: true,
  createdAt: true,
} as const;

export class MembershipRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  public async listActive(
    scope: TenantScope,
  ): Promise<readonly MembershipRecord[]> {
    return this.db.membership.findMany({
      where: { organizationId: scope.organizationId, status: "ACTIVE" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: SELECT,
    });
  }

  public async findActiveByUser(
    scope: TenantScope,
    userId: string,
  ): Promise<MembershipRecord | null> {
    return this.db.membership.findFirst({
      where: { organizationId: scope.organizationId, userId, status: "ACTIVE" },
      select: SELECT,
    });
  }

  public async findActiveById(
    scope: TenantScope,
    membershipId: string,
  ): Promise<MembershipRecord | null> {
    return this.db.membership.findFirst({
      where: {
        id: membershipId,
        organizationId: scope.organizationId,
        status: "ACTIVE",
      },
      select: SELECT,
    });
  }

  /** Throws a unique violation when the user already has an ACTIVE membership here (FR-042). */
  public async add(
    scope: TenantScope,
    userId: string,
    role: OrganizationRole,
  ): Promise<MembershipRecord> {
    return this.db.membership.create({
      data: {
        organizationId: scope.organizationId,
        userId,
        role,
        status: "ACTIVE",
      },
      select: SELECT,
    });
  }

  /**
   * Invitation acceptance: the acceptor is not a member yet, so no TenantScope exists. The caller
   * has already verified a valid invitation for `organizationId`. Throws a unique violation when
   * the user already has an ACTIVE membership here (FR-042).
   */
  public async addForInternal(
    organizationId: string,
    userId: string,
    role: OrganizationRole,
  ): Promise<MembershipRecord> {
    return this.db.membership.create({
      data: { organizationId, userId, role, status: "ACTIVE" },
      select: SELECT,
    });
  }

  /** Returns false when the ACTIVE membership is not in this tenant. */
  public async changeRole(
    scope: TenantScope,
    membershipId: string,
    role: OrganizationRole,
  ): Promise<boolean> {
    const result = await this.db.membership.updateMany({
      where: {
        id: membershipId,
        organizationId: scope.organizationId,
        status: "ACTIVE",
      },
      data: { role },
    });
    return result.count === 1;
  }

  /** Marks the membership REMOVED. The row stays for history. */
  public async remove(
    scope: TenantScope,
    membershipId: string,
  ): Promise<boolean> {
    const result = await this.db.membership.updateMany({
      where: {
        id: membershipId,
        organizationId: scope.organizationId,
        status: "ACTIVE",
      },
      data: { status: "REMOVED" },
    });
    return result.count === 1;
  }

  public async appendHistory(
    scope: TenantScope,
    entry: {
      readonly membershipId: string;
      readonly userId: string;
      readonly role: OrganizationRole;
      readonly action: MembershipHistoryAction;
      readonly actorUserId: string;
    },
  ): Promise<void> {
    await this.db.membershipHistory.create({
      data: { organizationId: scope.organizationId, ...entry },
    });
  }

  public async listHistory(
    scope: TenantScope,
  ): Promise<readonly MembershipHistoryRecord[]> {
    return this.db.membershipHistory.findMany({
      where: { organizationId: scope.organizationId },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    });
  }

  /** Tenant resolver: the caller's own ACTIVE membership in one organization, used to build a scope. */
  public async findActiveForInternal(
    organizationId: string,
    userId: string,
  ): Promise<MembershipRecord | null> {
    return this.db.membership.findFirst({
      where: { organizationId, userId, status: "ACTIVE" },
      select: SELECT,
    });
  }

  /** The caller's own ACTIVE memberships across organizations (`GET /me` style reads). */
  public async listActiveForCallerForInternal(
    userId: string,
  ): Promise<readonly CallerMembershipRecord[]> {
    const rows = await this.db.membership.findMany({
      where: { userId, status: "ACTIVE" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        organizationId: true,
        role: true,
        organization: { select: { organizationType: true, status: true } },
      },
    });
    return rows.map((row) => ({
      membershipId: row.id,
      organizationId: row.organizationId,
      role: row.role,
      organizationType: row.organization.organizationType,
      organizationStatus: row.organization.status,
    }));
  }

  /** Internal_API membership check for other services (SEC-005): role of a user in an organization. */
  public async findRoleForInternal(
    organizationId: string,
    userId: string,
  ): Promise<OrganizationRole | null> {
    const row = await this.db.membership.findFirst({
      where: { organizationId, userId, status: "ACTIVE" },
      select: { role: true },
    });
    return row?.role ?? null;
  }
}
