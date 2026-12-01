import type { Prisma } from "./generated/client.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import { ownsDonation, type DonationTx } from "./tenant-guard.ts";

type HoldRow = Prisma.DonationHoldGetPayload<object>;
type HoldKind = HoldRow["kind"];

export class DonationHoldRepository {
  private readonly tx: DonationTx;
  constructor(tx: DonationTx) {
    this.tx = tx;
  }

  /** Active holds of one of the caller's donations. */
  async listActive(scope: TenantScope, donationId: string): Promise<HoldRow[]> {
    return this.tx.donationHold.findMany({
      where: {
        donationId,
        releasedAt: null,
        donation: { donorOrganizationId: scope.organizationId },
      },
      orderBy: { placedAt: "asc" },
    });
  }

  /** Full hold history of one of the caller's donations. */
  async listAll(scope: TenantScope, donationId: string): Promise<HoldRow[]> {
    return this.tx.donationHold.findMany({
      where: {
        donationId,
        donation: { donorOrganizationId: scope.organizationId },
      },
      orderBy: { placedAt: "asc" },
    });
  }

  /** Returns null when the donation is not the caller's. */
  async place(
    scope: TenantScope,
    donationId: string,
    kind: HoldKind,
    reasonCode: string | null,
  ): Promise<HoldRow | null> {
    if (!(await ownsDonation(this.tx, scope, donationId))) return null;
    return this.tx.donationHold.create({
      data: { donationId, kind, reasonCode, placedByUserId: scope.userId },
    });
  }

  /** Releases the active hold of `kind`. Returns false when there is none on the caller's donation. */
  async release(
    scope: TenantScope,
    donationId: string,
    kind: HoldKind,
    now: Date,
  ): Promise<boolean> {
    const result = await this.tx.donationHold.updateMany({
      where: {
        donationId,
        kind,
        releasedAt: null,
        donation: { donorOrganizationId: scope.organizationId },
      },
      data: { releasedAt: now, releasedByUserId: scope.userId },
    });
    return result.count > 0;
  }

  /** Internal read for event consumers and moderation. */
  async listActiveForInternal(donationId: string): Promise<HoldRow[]> {
    return this.tx.donationHold.findMany({
      where: { donationId, releasedAt: null },
      orderBy: { placedAt: "asc" },
    });
  }

  /** Internal system hold (for example ORGANIZATION_SUSPENDED). `placedByUserId` is null for system holds. */
  async placeForInternal(
    donationId: string,
    kind: HoldKind,
    reasonCode: string | null,
    placedByUserId: string | null,
  ): Promise<HoldRow> {
    return this.tx.donationHold.create({
      data: { donationId, kind, reasonCode, placedByUserId },
    });
  }

  async releaseForInternal(
    donationId: string,
    kind: HoldKind,
    now: Date,
    releasedByUserId: string | null,
  ): Promise<boolean> {
    const result = await this.tx.donationHold.updateMany({
      where: { donationId, kind, releasedAt: null },
      data: { releasedAt: now, releasedByUserId },
    });
    return result.count > 0;
  }
}
