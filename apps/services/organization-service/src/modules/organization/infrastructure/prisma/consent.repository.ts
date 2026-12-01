/**
 * Consent record repository (FR-027, PRV-003). Append-only (SEC-010): no update or delete. The acting
 * user is always the scope's caller, so a consent cannot be recorded in another user's name.
 */
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { Db } from "./repository-support.ts";

export type ConsentAction = "GRANTED" | "REVOKED";

export interface ConsentRecordRow {
  readonly id: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly purpose: string;
  readonly policyVersion: string;
  readonly action: ConsentAction;
  readonly occurredAt: Date;
}

export class ConsentRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  public async record(
    scope: TenantScope,
    input: {
      readonly purpose: string;
      readonly policyVersion: string;
      readonly action: ConsentAction;
    },
  ): Promise<ConsentRecordRow> {
    const row = await this.db.consentRecord.create({
      data: {
        organizationId: scope.organizationId,
        userId: scope.callerUserId,
        purpose: input.purpose,
        policyVersion: input.policyVersion,
        action: input.action,
      },
    });
    return { ...row, action: row.action as ConsentAction };
  }

  /** Most recent record for a purpose, or null if none exists. */
  public async findLatest(
    scope: TenantScope,
    purpose: string,
  ): Promise<ConsentRecordRow | null> {
    const row = await this.db.consentRecord.findFirst({
      where: { organizationId: scope.organizationId, purpose },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    });
    return row === null
      ? null
      : { ...row, action: row.action as ConsentAction };
  }
}
