/**
 * Account status and platform role repositories. These tables are keyed by user, not by
 * organization, so they are not tenant data. All access is platform-admin or Internal_API work
 * and every method is named `...ForInternal`.
 */
import type { Db } from "./repository-support.ts";

export interface AccountStatusRecord {
  readonly userId: string;
  readonly status: string;
  readonly reason: string | null;
  readonly changedByUserId: string;
  readonly changedAt: Date;
}

export class AccountStatusRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  /** A row means DISABLED; no row means ACTIVE. */
  public async findForInternal(
    userId: string,
  ): Promise<AccountStatusRecord | null> {
    return this.db.accountStatus.findFirst({ where: { userId } });
  }

  public async disableForInternal(
    userId: string,
    reason: string | null,
    changedByUserId: string,
  ): Promise<void> {
    await this.db.accountStatus.upsert({
      where: { userId },
      create: { userId, status: "DISABLED", reason, changedByUserId },
      update: {
        status: "DISABLED",
        reason,
        changedByUserId,
        changedAt: new Date(),
      },
    });
  }

  /** Re-enables by deleting the row. Returns false when the account was not disabled. */
  public async enableForInternal(userId: string): Promise<boolean> {
    const result = await this.db.accountStatus.deleteMany({
      where: { userId },
    });
    return result.count === 1;
  }
}

export class PlatformRoleRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  public async isPlatformAdminForInternal(userId: string): Promise<boolean> {
    const row = await this.db.platformRoleAssignment.findFirst({
      where: { userId, role: "PLATFORM_ADMIN" },
      select: { userId: true },
    });
    return row !== null;
  }
}
