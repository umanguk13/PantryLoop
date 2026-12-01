/**
 * Capability version repository (FR-034, FR-037). Versions are immutable and append-only (SEC-010):
 * this repository has no update or delete method. The unique (organization_id, version) index makes
 * two concurrent appends collide instead of silently overwriting.
 */
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { Db } from "./repository-support.ts";

export interface CapabilityVersionRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly version: number;
  readonly codes: readonly string[];
  readonly createdAt: Date;
}

const SELECT = {
  id: true,
  organizationId: true,
  version: true,
  codes: true,
  createdAt: true,
} as const;

export class CapabilityRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  public async getLatest(
    scope: TenantScope,
  ): Promise<CapabilityVersionRecord | null> {
    return this.db.capabilityVersion.findFirst({
      where: { organizationId: scope.organizationId },
      orderBy: { version: "desc" },
      select: SELECT,
    });
  }

  public async listVersions(
    scope: TenantScope,
  ): Promise<readonly CapabilityVersionRecord[]> {
    return this.db.capabilityVersion.findMany({
      where: { organizationId: scope.organizationId },
      orderBy: { version: "asc" },
      select: SELECT,
    });
  }

  /** Appends version N+1. A unique violation means a concurrent writer won; callers retry or conflict. */
  public async appendVersion(
    scope: TenantScope,
    codes: readonly string[],
  ): Promise<CapabilityVersionRecord> {
    const latest = await this.getLatest(scope);
    return this.db.capabilityVersion.create({
      data: {
        organizationId: scope.organizationId,
        version: (latest?.version ?? 0) + 1,
        codes: [...codes],
      },
      select: SELECT,
    });
  }

  /** Internal_API bulk read: latest version per organization, keyed by organization id. */
  public async getLatestByOrganizationsForInternal(
    organizationIds: readonly string[],
  ): Promise<ReadonlyMap<string, CapabilityVersionRecord>> {
    if (organizationIds.length === 0) return new Map();
    const rows = await this.db.capabilityVersion.findMany({
      where: { organizationId: { in: [...organizationIds] } },
      orderBy: [{ organizationId: "asc" }, { version: "desc" }],
      distinct: ["organizationId"],
      select: SELECT,
    });
    return new Map(rows.map((row) => [row.organizationId, row]));
  }

  /** Internal_API: latest capability version of one organization. */
  public async getLatestForInternal(
    organizationId: string,
  ): Promise<CapabilityVersionRecord | null> {
    return this.db.capabilityVersion.findFirst({
      where: { organizationId },
      orderBy: { version: "desc" },
      select: SELECT,
    });
  }
}
