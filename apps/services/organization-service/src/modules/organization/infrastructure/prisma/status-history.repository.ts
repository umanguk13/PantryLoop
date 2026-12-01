/**
 * Organization status history (append-only, SEC-010). Status changes are made by platform admins and
 * reviewers, who hold no tenant membership, so the append method is `...ForInternal`.
 */
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { Db } from "./repository-support.ts";

export interface StatusHistoryRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly fromStatus: string;
  readonly toStatus: string;
  readonly reason: string | null;
  readonly actorUserId: string;
  readonly occurredAt: Date;
}

export class StatusHistoryRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  public async list(
    scope: TenantScope,
  ): Promise<readonly StatusHistoryRecord[]> {
    return this.db.statusHistory.findMany({
      where: { organizationId: scope.organizationId },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    });
  }

  /** Platform_Admin read: no tenant membership, so the organization id is explicit. */
  public async listForInternal(
    organizationId: string,
  ): Promise<readonly StatusHistoryRecord[]> {
    return this.db.statusHistory.findMany({
      where: { organizationId },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    });
  }

  public async appendForInternal(entry: {
    readonly organizationId: string;
    readonly fromStatus: string;
    readonly toStatus: string;
    readonly reason?: string | null;
    readonly actorUserId: string;
  }): Promise<void> {
    await this.db.statusHistory.create({
      data: {
        organizationId: entry.organizationId,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        reason: entry.reason ?? null,
        actorUserId: entry.actorUserId,
      },
    });
  }
}
