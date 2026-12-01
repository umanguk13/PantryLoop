/**
 * Organization aggregate repository: organization row, public profile, private profile (FR-010, FR-013).
 *
 * Public and private profile data live in different tables and different methods return different
 * shapes. The public read selects an explicit column list, so no private column can leak into it.
 */
import type { OrganizationStatus } from "../../domain/organization-status.ts";
import type {
  OrganizationRole,
  OrganizationType,
} from "../../domain/role-compatibility.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { Db } from "./repository-support.ts";

export interface OrganizationRecord {
  readonly id: string;
  readonly organizationType: OrganizationType;
  readonly status: OrganizationStatus;
  readonly statusBeforeSuspension: OrganizationStatus | null;
  readonly aggregateVersion: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface PublicProfileRecord {
  readonly organizationId: string;
  readonly organizationType: OrganizationType;
  readonly displayName: string;
  readonly publicLabel: string | null;
  readonly description: string | null;
}

export interface PrivateProfileRecord {
  readonly organizationId: string;
  readonly legalName: string;
}

export interface CreateOrganizationInput {
  readonly organizationType: OrganizationType;
  readonly displayName: string;
  readonly legalName: string;
  readonly publicLabel?: string | null;
  readonly description?: string | null;
  readonly creatorUserId: string;
  readonly creatorRole: OrganizationRole;
}

export interface PublicProfileChanges {
  readonly displayName?: string;
  readonly publicLabel?: string | null;
  readonly description?: string | null;
}

const ORGANIZATION_SELECT = {
  id: true,
  organizationType: true,
  status: true,
  statusBeforeSuspension: true,
  aggregateVersion: true,
  createdAt: true,
  updatedAt: true,
} as const;

export class OrganizationRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  /**
   * Creates the organization, both profiles and the creator's first ACTIVE membership in one
   * statement. No scope exists yet because the organization id is generated here, and the method
   * accepts no organization id.
   */
  public async createWithFirstAdmin(
    input: CreateOrganizationInput,
  ): Promise<OrganizationRecord> {
    return this.db.organization.create({
      data: {
        organizationType: input.organizationType,
        publicProfile: {
          create: {
            displayName: input.displayName,
            publicLabel: input.publicLabel ?? null,
            description: input.description ?? null,
          },
        },
        privateProfile: { create: { legalName: input.legalName } },
        memberships: {
          create: {
            userId: input.creatorUserId,
            role: input.creatorRole,
            status: "ACTIVE",
          },
        },
      },
      select: ORGANIZATION_SELECT,
    });
  }

  public async findById(
    scope: TenantScope,
  ): Promise<OrganizationRecord | null> {
    return this.db.organization.findFirst({
      where: { id: scope.organizationId },
      select: ORGANIZATION_SELECT,
    });
  }

  public async getPrivateProfile(
    scope: TenantScope,
  ): Promise<PrivateProfileRecord | null> {
    return this.db.privateProfile.findFirst({
      where: { organizationId: scope.organizationId },
      select: { organizationId: true, legalName: true },
    });
  }

  public async getOwnPublicProfile(
    scope: TenantScope,
  ): Promise<PublicProfileRecord | null> {
    const row = await this.db.publicProfile.findFirst({
      where: { organizationId: scope.organizationId },
      select: {
        organizationId: true,
        displayName: true,
        publicLabel: true,
        description: true,
        organization: { select: { organizationType: true } },
      },
    });
    return row === null ? null : toPublicProfile(row);
  }

  /**
   * Optimistic update of the public profile. Returns false when `expectedVersion` is stale
   * (caller maps to VERSION_CONFLICT). Bumps the aggregate version on success.
   */
  public async updatePublicProfile(
    scope: TenantScope,
    expectedVersion: number,
    changes: PublicProfileChanges,
  ): Promise<boolean> {
    const bumped = await this.db.organization.updateMany({
      where: { id: scope.organizationId, aggregateVersion: expectedVersion },
      data: { aggregateVersion: { increment: 1 } },
    });
    if (bumped.count === 0) {
      return false;
    }
    await this.db.publicProfile.updateMany({
      where: { organizationId: scope.organizationId },
      data: {
        ...(changes.displayName !== undefined
          ? { displayName: changes.displayName }
          : {}),
        ...(changes.publicLabel !== undefined
          ? { publicLabel: changes.publicLabel }
          : {}),
        ...(changes.description !== undefined
          ? { description: changes.description }
          : {}),
      },
    });
    return true;
  }

  public async updatePrivateProfile(
    scope: TenantScope,
    expectedVersion: number,
    changes: { readonly legalName: string },
  ): Promise<boolean> {
    const bumped = await this.db.organization.updateMany({
      where: { id: scope.organizationId, aggregateVersion: expectedVersion },
      data: { aggregateVersion: { increment: 1 } },
    });
    if (bumped.count === 0) {
      return false;
    }
    await this.db.privateProfile.updateMany({
      where: { organizationId: scope.organizationId },
      data: { legalName: changes.legalName },
    });
    return true;
  }

  /** FR-013: public read. Returns null unless the organization is VERIFIED. Public columns only. */
  public async getPublicProfileForPublic(
    organizationId: string,
  ): Promise<PublicProfileRecord | null> {
    const row = await this.db.publicProfile.findFirst({
      where: { organizationId, organization: { status: "VERIFIED" } },
      select: {
        organizationId: true,
        displayName: true,
        publicLabel: true,
        description: true,
        organization: { select: { organizationType: true } },
      },
    });
    return row === null ? null : toPublicProfile(row);
  }

  /** Display names for the caller's own organization list (FR-066). Public column only. */
  public async findDisplayNamesForInternal(
    organizationIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    if (organizationIds.length === 0) return new Map();
    const rows = await this.db.publicProfile.findMany({
      where: { organizationId: { in: [...organizationIds] } },
      select: { organizationId: true, displayName: true },
    });
    return new Map(rows.map((r) => [r.organizationId, r.displayName]));
  }

  public async findByIdForInternal(
    organizationId: string,
  ): Promise<OrganizationRecord | null> {
    return this.db.organization.findFirst({
      where: { id: organizationId },
      select: ORGANIZATION_SELECT,
    });
  }

  /**
   * Internal_API bulk snapshots (FR-065): one keyset page ordered by (created_at, id) ascending.
   * Both columns never change after insert, so rows inserted during a walk land at the end and no
   * existing row is skipped or repeated. `after` is the last row of the previous page.
   */
  public async listPageAfterForInternal(
    after: { readonly createdAt: Date; readonly id: string } | null,
    limit: number,
  ): Promise<readonly OrganizationRecord[]> {
    return this.db.organization.findMany({
      where:
        after === null
          ? {}
          : {
              OR: [
                { createdAt: { gt: after.createdAt } },
                { createdAt: after.createdAt, id: { gt: after.id } },
              ],
            },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: limit,
      select: ORGANIZATION_SELECT,
    });
  }

  /**
   * Status change by a platform admin or reviewer (no tenant membership). Optimistic on
   * `expectedVersion`; returns false when stale.
   */
  public async updateStatusForInternal(
    organizationId: string,
    expectedVersion: number,
    next: {
      readonly status: OrganizationStatus;
      readonly statusBeforeSuspension: OrganizationStatus | null;
    },
  ): Promise<boolean> {
    const result = await this.db.organization.updateMany({
      where: { id: organizationId, aggregateVersion: expectedVersion },
      data: {
        status: next.status,
        statusBeforeSuspension: next.statusBeforeSuspension,
        aggregateVersion: { increment: 1 },
      },
    });
    return result.count === 1;
  }
}

function toPublicProfile(row: {
  readonly organizationId: string;
  readonly displayName: string;
  readonly publicLabel: string | null;
  readonly description: string | null;
  readonly organization: { readonly organizationType: OrganizationType };
}): PublicProfileRecord {
  return {
    organizationId: row.organizationId,
    organizationType: row.organization.organizationType,
    displayName: row.displayName,
    publicLabel: row.publicLabel,
    description: row.description,
  };
}
