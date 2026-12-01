import type { Prisma } from "./generated/client.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import { ownsDonation, type DonationTx } from "./tenant-guard.ts";

type PublicLocationRow = Prisma.DonationLocationPublicGetPayload<object>;
type PrivateLocationRow = Prisma.DonationLocationPrivateGetPayload<object>;

export interface PublicLocationInput {
  readonly approxLat: number;
  readonly approxLng: number;
  readonly publicLabel?: string | null;
  readonly localityLabel?: string | null;
}

export interface PrivateLocationInput {
  readonly exactAddress: string;
  readonly exactLat: number;
  readonly exactLng: number;
  readonly pickupInstructions?: string | null;
}

/**
 * Public and private pickup location live in separate tables and are read through separate methods, so no
 * method ever returns both shapes together (FR-040, FR-041, FR-103).
 */
export class DonationLocationRepository {
  private readonly tx: DonationTx;
  constructor(tx: DonationTx) {
    this.tx = tx;
  }

  /** Returns null when the donation is not the caller's. */
  async upsertPublic(
    scope: TenantScope,
    donationId: string,
    input: PublicLocationInput,
  ): Promise<PublicLocationRow | null> {
    if (!(await ownsDonation(this.tx, scope, donationId))) return null;
    const data = {
      approxLat: input.approxLat,
      approxLng: input.approxLng,
      publicLabel: input.publicLabel ?? null,
      localityLabel: input.localityLabel ?? null,
    };
    return this.tx.donationLocationPublic.upsert({
      where: { donationId },
      create: { donationId, ...data },
      update: data,
    });
  }

  /** Returns null when the donation is not the caller's. */
  async upsertPrivate(
    scope: TenantScope,
    donationId: string,
    input: PrivateLocationInput,
  ): Promise<PrivateLocationRow | null> {
    if (!(await ownsDonation(this.tx, scope, donationId))) return null;
    const data = {
      exactAddress: input.exactAddress,
      exactLat: input.exactLat,
      exactLng: input.exactLng,
      pickupInstructions: input.pickupInstructions ?? null,
    };
    return this.tx.donationLocationPrivate.upsert({
      where: { donationId },
      create: { donationId, ...data },
      update: data,
    });
  }

  async findPublic(
    scope: TenantScope,
    donationId: string,
  ): Promise<PublicLocationRow | null> {
    return this.tx.donationLocationPublic.findFirst({
      where: {
        donationId,
        donation: { donorOrganizationId: scope.organizationId },
      },
    });
  }

  async findPrivate(
    scope: TenantScope,
    donationId: string,
  ): Promise<PrivateLocationRow | null> {
    return this.tx.donationLocationPrivate.findFirst({
      where: {
        donationId,
        donation: { donorOrganizationId: scope.organizationId },
      },
    });
  }

  /** Public marketplace read, published listings only. */
  async findPublicForPublic(
    donationId: string,
  ): Promise<PublicLocationRow | null> {
    return this.tx.donationLocationPublic.findFirst({
      where: { donationId, donation: { listingStatus: "PUBLISHED" } },
    });
  }

  /** Platform_Admin read of the public location by id alone (FR-101). Public columns only. */
  /** Internal batch read of Public_Locations only, for bulk snapshots. */
  async listPublicForInternal(
    donationIds: readonly string[],
  ): Promise<PublicLocationRow[]> {
    return this.tx.donationLocationPublic.findMany({
      where: { donationId: { in: [...donationIds] } },
    });
  }

  async findPublicForInternal(
    donationId: string,
  ): Promise<PublicLocationRow | null> {
    return this.tx.donationLocationPublic.findUnique({
      where: { donationId },
    });
  }

  /** Internal read for the private-location internal endpoint. The caller must already hold a valid grant. */
  async findPrivateForInternal(
    donationId: string,
  ): Promise<PrivateLocationRow | null> {
    return this.tx.donationLocationPrivate.findUnique({
      where: { donationId },
    });
  }
}
