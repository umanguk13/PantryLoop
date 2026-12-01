/**
 * Location repository (FR-020, FR-021, FR-024, PRV-003).
 *
 * Public and private parts are separate tables and separate methods with separate return shapes.
 * No method joins them into one record.
 */
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { Db } from "./repository-support.ts";

export interface PublicLocationRecord {
  readonly locationId: string;
  readonly organizationId: string;
  readonly approxLat: number;
  readonly approxLng: number;
  readonly publicLabel: string | null;
  readonly storefrontAddress: string | null;
}

export interface PrivateLocationRecord {
  readonly locationId: string;
  readonly organizationId: string;
  readonly exactAddress: string;
  readonly exactLat: number;
  readonly exactLng: number;
}

export interface CreateLocationInput {
  readonly exactAddress: string;
  readonly exactLat: number;
  readonly exactLng: number;
  /** Derived by the domain from the exact point and the configured precision (FR-021). */
  readonly approxLat: number;
  readonly approxLng: number;
  readonly publicLabel?: string | null;
}

export interface UpdateLocationInput {
  readonly exactAddress: string;
  readonly exactLat: number;
  readonly exactLng: number;
  readonly approxLat: number;
  readonly approxLng: number;
  readonly publicLabel?: string | null;
}

const PUBLIC_SELECT = {
  locationId: true,
  organizationId: true,
  approxLat: true,
  approxLng: true,
  publicLabel: true,
  storefrontAddress: true,
} as const;

export class LocationRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  /** Returns the new location id. Public and private rows are written together. */
  public async create(
    scope: TenantScope,
    input: CreateLocationInput,
  ): Promise<string> {
    const created = await this.db.location.create({
      data: {
        organizationId: scope.organizationId,
        publicPart: {
          create: {
            organizationId: scope.organizationId,
            approxLat: input.approxLat,
            approxLng: input.approxLng,
            publicLabel: input.publicLabel ?? null,
          },
        },
        privatePart: {
          create: {
            organizationId: scope.organizationId,
            exactAddress: input.exactAddress,
            exactLat: input.exactLat,
            exactLng: input.exactLng,
          },
        },
      },
      select: { id: true },
    });
    return created.id;
  }

  public async update(
    scope: TenantScope,
    locationId: string,
    input: UpdateLocationInput,
  ): Promise<boolean> {
    const privateResult = await this.db.locationPrivate.updateMany({
      where: { locationId, organizationId: scope.organizationId },
      data: {
        exactAddress: input.exactAddress,
        exactLat: input.exactLat,
        exactLng: input.exactLng,
      },
    });
    if (privateResult.count === 0) {
      return false;
    }
    await this.db.locationPublic.updateMany({
      where: { locationId, organizationId: scope.organizationId },
      data: {
        approxLat: input.approxLat,
        approxLng: input.approxLng,
        ...(input.publicLabel !== undefined
          ? { publicLabel: input.publicLabel }
          : {}),
      },
    });
    return true;
  }

  public async listPublic(
    scope: TenantScope,
  ): Promise<readonly PublicLocationRecord[]> {
    return this.db.locationPublic.findMany({
      where: { organizationId: scope.organizationId },
      select: PUBLIC_SELECT,
    });
  }

  /** Exact address and coordinates. Callers must enforce the purpose-bound read rule (FR-025). */
  public async getPrivate(
    scope: TenantScope,
    locationId: string,
  ): Promise<PrivateLocationRecord | null> {
    return this.db.locationPrivate.findFirst({
      where: { locationId, organizationId: scope.organizationId },
      select: {
        locationId: true,
        organizationId: true,
        exactAddress: true,
        exactLat: true,
        exactLng: true,
      },
    });
  }

  /**
   * ADR-0002 owner-side read (FR-120). No tenant scope: the caller is a verified service, not a
   * member. The location must belong to `organizationId`, so a mismatched pair reads as absent.
   */
  public async getPrivateForInternal(
    organizationId: string,
    locationId: string,
  ): Promise<PrivateLocationRecord | null> {
    return this.db.locationPrivate.findFirst({
      where: { locationId, organizationId },
      select: {
        locationId: true,
        organizationId: true,
        exactAddress: true,
        exactLat: true,
        exactLng: true,
      },
    });
  }

  public async exists(
    scope: TenantScope,
    locationId: string,
  ): Promise<boolean> {
    const row = await this.db.location.findFirst({
      where: { id: locationId, organizationId: scope.organizationId },
      select: { id: true },
    });
    return row !== null;
  }

  /** FR-024: make the storefront address public. Returns false when the location is not in this tenant. */
  public async activateStorefront(
    scope: TenantScope,
    locationId: string,
    consentRecordId: string,
    storefrontAddress: string,
  ): Promise<boolean> {
    if (!(await this.exists(scope, locationId))) {
      return false;
    }
    await this.db.storefrontDesignation.upsert({
      where: { locationId },
      create: { locationId, consentRecordId },
      update: { consentRecordId, activatedAt: new Date(), revokedAt: null },
    });
    await this.db.locationPublic.updateMany({
      where: { locationId, organizationId: scope.organizationId },
      data: { storefrontAddress },
    });
    return true;
  }

  public async revokeStorefront(
    scope: TenantScope,
    locationId: string,
  ): Promise<boolean> {
    if (!(await this.exists(scope, locationId))) {
      return false;
    }
    await this.db.storefrontDesignation.updateMany({
      where: { locationId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.db.locationPublic.updateMany({
      where: { locationId, organizationId: scope.organizationId },
      data: { storefrontAddress: null },
    });
    return true;
  }

  /** FR-013: public locations of a VERIFIED organization only. Public columns only. */
  public async listPublicForPublic(
    organizationId: string,
  ): Promise<readonly PublicLocationRecord[]> {
    return this.db.locationPublic.findMany({
      where: {
        organizationId,
        location: { organization: { status: "VERIFIED" } },
      },
      select: PUBLIC_SELECT,
    });
  }
}
