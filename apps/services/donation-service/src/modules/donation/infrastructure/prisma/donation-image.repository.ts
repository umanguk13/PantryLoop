import type { Prisma } from "./generated/client.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import { ownsDonation, type DonationTx } from "./tenant-guard.ts";

type ImageRow = Prisma.DonationImageGetPayload<object>;

export interface NewImageInput {
  readonly storageKey: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly position: number;
}

export class DonationImageRepository {
  private readonly tx: DonationTx;
  constructor(tx: DonationTx) {
    this.tx = tx;
  }

  /** Returns null when the donation is not the caller's. */
  async add(
    scope: TenantScope,
    donationId: string,
    input: NewImageInput,
  ): Promise<ImageRow | null> {
    if (!(await ownsDonation(this.tx, scope, donationId))) return null;
    return this.tx.donationImage.create({
      data: { ...input, donationId, uploadedByUserId: scope.userId },
    });
  }

  /** Active (not soft-deleted) images in display order. */
  async listActive(
    scope: TenantScope,
    donationId: string,
  ): Promise<ImageRow[]> {
    return this.tx.donationImage.findMany({
      where: {
        donationId,
        deletedAt: null,
        donation: { donorOrganizationId: scope.organizationId },
      },
      orderBy: { position: "asc" },
    });
  }

  /**
   * Internal read by donation and image id, without a tenant filter. The image-access use case
   * decides who may see it (FR-056). Never reachable from a client route on its own.
   */
  async findActiveForInternal(
    donationId: string,
    imageId: string,
  ): Promise<ImageRow | null> {
    return this.tx.donationImage.findFirst({
      where: { id: imageId, donationId, deletedAt: null },
    });
  }

  /** Internal list by donation id alone, in display order. The caller must authorize first. */
  /** Internal batch list of active images for several donations, in display order, for bulk snapshots. */
  async listActiveByDonationsForInternal(
    donationIds: readonly string[],
  ): Promise<ImageRow[]> {
    return this.tx.donationImage.findMany({
      where: { donationId: { in: [...donationIds] }, deletedAt: null },
      orderBy: [{ position: "asc" }, { id: "asc" }],
    });
  }

  async listActiveForInternal(donationId: string): Promise<ImageRow[]> {
    return this.tx.donationImage.findMany({
      where: { donationId, deletedAt: null },
      orderBy: { position: "asc" },
    });
  }

  async countActive(scope: TenantScope, donationId: string): Promise<number> {
    return this.tx.donationImage.count({
      where: {
        donationId,
        deletedAt: null,
        donation: { donorOrganizationId: scope.organizationId },
      },
    });
  }

  /** Soft delete. Returns false when no active image of the caller's donation matches. */
  async softDelete(
    scope: TenantScope,
    donationId: string,
    imageId: string,
    now: Date,
  ): Promise<boolean> {
    const result = await this.tx.donationImage.updateMany({
      where: {
        id: imageId,
        donationId,
        deletedAt: null,
        donation: { donorOrganizationId: scope.organizationId },
      },
      data: { deletedAt: now },
    });
    return result.count > 0;
  }
}
