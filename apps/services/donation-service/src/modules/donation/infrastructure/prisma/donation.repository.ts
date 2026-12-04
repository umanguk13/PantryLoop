import type { Prisma } from "./generated/client.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import { ownedDonationWhere, type DonationTx } from "./tenant-guard.ts";

type DonationRow = Prisma.DonationGetPayload<object>;

/** Columns a caller may never set through a patch: identity, ownership, version and creation data. */
type ProtectedColumns =
  | "id"
  | "donorOrganizationId"
  | "aggregateVersion"
  | "createdByUserId"
  | "createdAt";

export type DonationPatch = Omit<
  Prisma.DonationUncheckedUpdateManyInput,
  ProtectedColumns
>;
export type DonationDraftInput = Omit<
  Prisma.DonationUncheckedCreateInput,
  ProtectedColumns | "listingStatus" | "availabilityStatus"
>;

export interface DonationListFilter {
  readonly listingStatus?: DonationRow["listingStatus"];
  readonly availabilityStatus?: DonationRow["availabilityStatus"];
  readonly limit: number;
  /** Keyset cursor: the id of the last row of the previous page. */
  readonly afterId?: string;
}

/** Published public-view shape (FR-103). No private location, no creator, no organization identifier. */
const publicSelect = {
  id: true,
  aggregateVersion: true,
  availabilityStatus: true,
  foodName: true,
  description: true,
  categoryCode: true,
  foodConditionCode: true,
  allergenMode: true,
  allergenCodes: true,
  storageCodes: true,
  handlingCodes: true,
  preparedAt: true,
  useByAt: true,
  collectionWindowStartAt: true,
  collectionDeadlineAt: true,
  currentQuantity: true,
  currentUnitCode: true,
  publishedAt: true,
  locationPublic: true,
  images: {
    where: { deletedAt: null },
    orderBy: { position: "asc" },
    select: { id: true, storageKey: true, contentType: true, position: true },
  },
} satisfies Prisma.DonationSelect;

export type PublicDonationView = Prisma.DonationGetPayload<{
  select: typeof publicSelect;
}>;

export class DonationRepository {
  private readonly tx: DonationTx;
  constructor(tx: DonationTx) {
    this.tx = tx;
  }

  /** New donations always start as DRAFT and AVAILABLE, owned by the scope's organization and user. */
  async createDraft(
    scope: TenantScope,
    input: DonationDraftInput,
  ): Promise<DonationRow> {
    return this.tx.donation.create({
      data: {
        ...input,
        donorOrganizationId: scope.organizationId,
        createdByUserId: scope.userId,
        listingStatus: "DRAFT",
        availabilityStatus: "AVAILABLE",
      },
    });
  }

  async findById(
    scope: TenantScope,
    donationId: string,
  ): Promise<DonationRow | null> {
    return this.tx.donation.findFirst({
      where: ownedDonationWhere(scope, donationId),
    });
  }

  async list(
    scope: TenantScope,
    filter: DonationListFilter,
  ): Promise<DonationRow[]> {
    return this.tx.donation.findMany({
      where: {
        donorOrganizationId: scope.organizationId,
        ...(filter.listingStatus === undefined
          ? {}
          : { listingStatus: filter.listingStatus }),
        ...(filter.availabilityStatus === undefined
          ? {}
          : { availabilityStatus: filter.availabilityStatus }),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: filter.limit,
      ...(filter.afterId === undefined
        ? {}
        : { cursor: { id: filter.afterId }, skip: 1 }),
    });
  }

  /**
   * Optimistic update: applies the patch only when the stored version equals `expectedVersion`, and bumps the
   * version. Returns null when the donation is not the caller's or the version is stale.
   */
  async update(
    scope: TenantScope,
    donationId: string,
    expectedVersion: number,
    patch: DonationPatch,
  ): Promise<DonationRow | null> {
    const result = await this.tx.donation.updateMany({
      where: {
        ...ownedDonationWhere(scope, donationId),
        aggregateVersion: expectedVersion,
      },
      data: { ...patch, aggregateVersion: { increment: 1 } },
    });
    if (result.count === 0) return null;
    return this.findById(scope, donationId);
  }

  /** Public marketplace read: published listings only, public columns only (FR-103). */
  async findPublishedForPublic(
    donationId: string,
  ): Promise<PublicDonationView | null> {
    return this.tx.donation.findFirst({
      where: { id: donationId, listingStatus: "PUBLISHED" },
      select: publicSelect,
    });
  }

  /** Internal read by id alone, for the internal API and event consumers. Never reachable from a client route. */
  async findByIdForInternal(donationId: string): Promise<DonationRow | null> {
    return this.tx.donation.findUnique({ where: { id: donationId } });
  }

  /**
   * Internal keyset page for bulk snapshots (FR-092). Orders by creation time truncated to milliseconds (the
   * precision of the cursor), then id, ascending, so rows inserted after a page was read always sort after its
   * cursor and updates never move a row. Returns full rows in that order.
   */
  async listPageForInternal(
    limit: number,
    after?: { readonly createdAt: Date; readonly id: string },
  ): Promise<DonationRow[]> {
    const afterAt = after?.createdAt ?? null;
    const afterId = after?.id ?? null;
    const keys = await this.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM "donation"."donation"
      WHERE ${afterAt}::timestamptz IS NULL
         OR (date_trunc('milliseconds', created_at), id::text) > (${afterAt}::timestamptz, ${afterId}::text)
      ORDER BY date_trunc('milliseconds', created_at) ASC, id::text ASC
      LIMIT ${limit}`;
    const ids = keys.map((key) => key.id);
    if (ids.length === 0) return [];
    const rows = await this.tx.donation.findMany({
      where: { id: { in: ids } },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row === undefined ? [] : [row];
    });
  }

  /** Internal read for the reservation saga: the donation currently holding `reservationId`. */
  async findByReservationIdForInternal(
    reservationId: string,
  ): Promise<DonationRow | null> {
    return this.tx.donation.findFirst({ where: { reservationId } });
  }

  /** Internal read for the expiration sweeper: published donations whose collection deadline has passed. */
  async listDueForExpiryForInternal(
    now: Date,
    limit: number,
  ): Promise<DonationRow[]> {
    return this.tx.donation.findMany({
      where: { listingStatus: "PUBLISHED", collectionDeadlineAt: { lt: now } },
      orderBy: [{ collectionDeadlineAt: "asc" }, { id: "asc" }],
      take: limit,
    });
  }

  /**
   * Internal claim for the expiration sweeper (FR-068, FR-070). Locks and returns the oldest PUBLISHED or PAUSED,
   * AVAILABLE donation whose collection deadline is at or before `now`, skipping rows another transaction has
   * locked, so concurrent sweepers never claim the same row. The lock lasts until the transaction ends.
   * `excludeIds` lets a caller skip rows it already failed on. `donorOrganizationId` narrows the claim to one tenant.
   */
  async claimNextDueForExpiryForInternal(
    now: Date,
    options: {
      readonly excludeIds?: readonly string[];
      readonly donorOrganizationId?: string;
    } = {},
  ): Promise<{ id: string; aggregateVersion: number } | null> {
    const exclude = [...(options.excludeIds ?? [])];
    const organization = options.donorOrganizationId ?? null;
    const rows = await this.tx.$queryRaw<
      { id: string; aggregate_version: number }[]
    >`SELECT id::text AS id, aggregate_version FROM "donation"."donation"
      WHERE listing_status IN ('PUBLISHED', 'PAUSED')
        AND availability_status = 'AVAILABLE'
        AND collection_deadline_at IS NOT NULL
        AND collection_deadline_at <= ${now}::timestamptz
        AND id::text <> ALL(${exclude}::text[])
        AND (${organization}::text IS NULL OR donor_organization_id::text = ${organization}::text)
      ORDER BY collection_deadline_at ASC, id ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED`;
    const row = rows[0];
    return row === undefined
      ? null
      : { id: row.id, aggregateVersion: row.aggregate_version };
  }

  /** Internal read for organization suspension and reactivation handling. */
  async listIdsByOrganizationForInternal(
    organizationId: string,
  ): Promise<string[]> {
    const rows = await this.tx.donation.findMany({
      where: { donorOrganizationId: organizationId },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    return rows.map((row) => row.id);
  }

  /** Internal optimistic update for consumer and sweeper driven transitions. */
  async updateForInternal(
    donationId: string,
    expectedVersion: number,
    patch: DonationPatch,
  ): Promise<DonationRow | null> {
    const result = await this.tx.donation.updateMany({
      where: { id: donationId, aggregateVersion: expectedVersion },
      data: { ...patch, aggregateVersion: { increment: 1 } },
    });
    if (result.count === 0) return null;
    return this.findByIdForInternal(donationId);
  }
}
