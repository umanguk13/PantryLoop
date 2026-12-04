import type { Prisma } from "./generated/client.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import { ownsDonation, type DonationTx } from "./tenant-guard.ts";

type StatusHistoryRow = Prisma.DonationStatusHistoryGetPayload<object>;
type QuantityHistoryRow = Prisma.DonationQuantityHistoryGetPayload<object>;
type RevisionRow = Prisma.DonationRevisionGetPayload<object>;

export interface StatusChangeInput {
  readonly fromListingStatus?: string | null;
  readonly toListingStatus?: string | null;
  readonly fromAvailabilityStatus?: string | null;
  readonly toAvailabilityStatus?: string | null;
  readonly reasonCode?: string | null;
}

export interface QuantityChangeInput {
  readonly kind: "ORIGINAL_DECLARED" | "CHANGED";
  readonly previousQuantity?: string | null;
  readonly previousUnitCode?: string | null;
  readonly newQuantity: string;
  readonly newUnitCode: string;
  readonly donationVersion: number;
}

export interface RevisionInput {
  readonly changedFieldCodes: readonly string[];
  readonly donationVersion: number;
}

function statusData(
  donationId: string,
  input: StatusChangeInput,
  actor: string,
) {
  return {
    donationId,
    fromListingStatus: input.fromListingStatus ?? null,
    toListingStatus: input.toListingStatus ?? null,
    fromAvailabilityStatus: input.fromAvailabilityStatus ?? null,
    toAvailabilityStatus: input.toAvailabilityStatus ?? null,
    reasonCode: input.reasonCode ?? null,
    actorUserId: actor,
  };
}

/** Status, quantity and revision history. Append and read only: no update or delete method exists. */
export class DonationHistoryRepository {
  private readonly tx: DonationTx;
  constructor(tx: DonationTx) {
    this.tx = tx;
  }

  /** Returns null when the donation is not the caller's. */
  async appendStatusChange(
    scope: TenantScope,
    donationId: string,
    input: StatusChangeInput,
  ): Promise<StatusHistoryRow | null> {
    if (!(await ownsDonation(this.tx, scope, donationId))) return null;
    return this.tx.donationStatusHistory.create({
      data: statusData(donationId, input, scope.userId),
    });
  }

  /** Sweeper and consumer transitions. The actor is "system" or the originating service identity. */
  async appendStatusChangeForInternal(
    donationId: string,
    input: StatusChangeInput,
    actor: string,
  ): Promise<StatusHistoryRow> {
    return this.tx.donationStatusHistory.create({
      data: statusData(donationId, input, actor),
    });
  }

  async listStatusChanges(
    scope: TenantScope,
    donationId: string,
  ): Promise<StatusHistoryRow[]> {
    return this.tx.donationStatusHistory.findMany({
      where: {
        donationId,
        donation: { donorOrganizationId: scope.organizationId },
      },
      orderBy: { occurredAt: "asc" },
    });
  }

  async appendQuantityChange(
    scope: TenantScope,
    donationId: string,
    input: QuantityChangeInput,
  ): Promise<QuantityHistoryRow | null> {
    if (!(await ownsDonation(this.tx, scope, donationId))) return null;
    return this.tx.donationQuantityHistory.create({
      data: {
        donationId,
        kind: input.kind,
        previousQuantity: input.previousQuantity ?? null,
        previousUnitCode: input.previousUnitCode ?? null,
        newQuantity: input.newQuantity,
        newUnitCode: input.newUnitCode,
        actorUserId: scope.userId,
        donationVersion: input.donationVersion,
      },
    });
  }

  async listQuantityChanges(
    scope: TenantScope,
    donationId: string,
  ): Promise<QuantityHistoryRow[]> {
    return this.tx.donationQuantityHistory.findMany({
      where: {
        donationId,
        donation: { donorOrganizationId: scope.organizationId },
      },
      orderBy: { occurredAt: "asc" },
    });
  }

  /** Platform_Admin read (FR-104): all three history kinds of one donation by id alone. */
  async listAllForInternal(donationId: string): Promise<{
    status: StatusHistoryRow[];
    quantity: QuantityHistoryRow[];
    revisions: RevisionRow[];
  }> {
    const where = { donationId };
    const [status, quantity, revisions] = await Promise.all([
      this.tx.donationStatusHistory.findMany({ where }),
      this.tx.donationQuantityHistory.findMany({ where }),
      this.tx.donationRevision.findMany({ where }),
    ]);
    return { status, quantity, revisions };
  }

  async appendRevision(
    scope: TenantScope,
    donationId: string,
    input: RevisionInput,
  ): Promise<RevisionRow | null> {
    if (!(await ownsDonation(this.tx, scope, donationId))) return null;
    return this.tx.donationRevision.create({
      data: {
        donationId,
        changedFieldCodes: [...input.changedFieldCodes],
        actorUserId: scope.userId,
        donationVersion: input.donationVersion,
      },
    });
  }

  async listRevisions(
    scope: TenantScope,
    donationId: string,
  ): Promise<RevisionRow[]> {
    return this.tx.donationRevision.findMany({
      where: {
        donationId,
        donation: { donorOrganizationId: scope.organizationId },
      },
      orderBy: { occurredAt: "asc" },
    });
  }
}
