import type { Prisma } from "./generated/client.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import { ownsDonation, type DonationTx } from "./tenant-guard.ts";

export type AuditEventRow = Prisma.AuditEventGetPayload<object>;

export interface AuditEventCursor {
  readonly occurredAt: Date;
  readonly id: string;
}

/**
 * Read-only access to `audit_event` for one donation (FR-122). The runtime role holds SELECT and INSERT only,
 * and this class issues SELECT only. Rows are ordered by (occurredAt, id) and keyset paginated.
 */
export class DonationAuditRepository {
  private readonly tx: DonationTx;
  constructor(tx: DonationTx) {
    this.tx = tx;
  }

  /** Donor read. Returns an empty list when the donation is not the scope organization's. */
  async listForDonation(
    scope: TenantScope,
    donationId: string,
    take: number,
    after?: AuditEventCursor,
  ): Promise<AuditEventRow[]> {
    if (!(await ownsDonation(this.tx, scope, donationId))) return [];
    return this.query(donationId, take, after);
  }

  /** Platform_Admin read by donation id alone. The caller authorizes first. */
  async listForDonationForInternal(
    donationId: string,
    take: number,
    after?: AuditEventCursor,
  ): Promise<AuditEventRow[]> {
    return this.query(donationId, take, after);
  }

  private async query(
    donationId: string,
    take: number,
    after: AuditEventCursor | undefined,
  ): Promise<AuditEventRow[]> {
    const where: Prisma.AuditEventWhereInput = {
      resource: `donation:${donationId}`,
      ...(after !== undefined && {
        OR: [
          { occurredAt: { gt: after.occurredAt } },
          { occurredAt: after.occurredAt, id: { gt: after.id } },
        ],
      }),
    };
    return this.tx.auditEvent.findMany({
      where,
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      take,
    });
  }
}
