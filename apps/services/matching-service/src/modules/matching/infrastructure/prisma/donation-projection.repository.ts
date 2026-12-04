import { mergeIfNewer } from "../../domain/projection-merge.ts";
import type {
  DonationSnapshot,
  ListingStatus,
} from "../../domain/snapshot-types.ts";
import type { MatchingTx } from "./client.ts";
import {
  searchMarketplaceRows,
  toIso,
  type DonationProjectionRow,
  type MarketplaceSearchFilters,
} from "./geo-query.ts";

/**
 * A donation projection row (FR-001): the public-safe snapshot plus the time of the source event.
 * It carries approximate location only. No exact address, exact coordinate or contact exists in this
 * service (PRV-001, PRV-002).
 */
export interface DonationProjectionRecord extends DonationSnapshot {
  /** Occurrence time of the source event, ISO 8601 UTC. */
  readonly sourceEventAt: string;
}

export interface UpsertResult {
  /** True when the incoming version replaced or created the row. False when it was stale or a duplicate. */
  readonly applied: boolean;
}

export interface MarketplacePage {
  readonly items: readonly DonationProjectionRecord[];
  /** Keyset position of the last returned item, or null on the last page. */
  readonly next: {
    readonly collectionDeadline: Date;
    readonly donationId: string;
  } | null;
}

const LISTING_STATUSES: ReadonlySet<string> = new Set([
  "DRAFT",
  "PUBLISHED",
  "PAUSED",
  "CANCELLED",
  "EXPIRED",
  "RESERVED",
  "COMPLETED",
]);

export function toDonationProjectionRecord(
  row: DonationProjectionRow,
): DonationProjectionRecord {
  if (!LISTING_STATUSES.has(row.listing_status)) {
    // The CHECK constraint makes this unreachable. It keeps the cast below honest.
    throw new Error("Unknown listing status in donation projection");
  }
  return {
    donationId: row.donation_id,
    aggregateVersion: row.aggregate_version,
    sourceEventAt: toIso(row.source_event_at),
    listingStatus: row.listing_status as ListingStatus,
    categoryCode: row.category_code,
    quantity: row.quantity,
    unit: row.unit,
    collectionDeadline: toIso(row.collection_deadline),
    pickupWindow: {
      from: toIso(row.pickup_window_from),
      to: toIso(row.pickup_window_to),
    },
    handlingStorageTags: row.handling_storage_tags ?? [],
    approxLat: row.approx_lat,
    approxLng: row.approx_lng,
    approxPrecisionMeters: row.approx_precision_meters,
  };
}

/** Projection of one donation for marketplace discovery (FR-001, FR-003). Runs on the unit-of-work transaction. */
export class DonationProjectionRepository {
  private readonly tx: MatchingTx;

  constructor(tx: MatchingTx) {
    this.tx = tx;
  }

  async findById(
    donationId: string,
  ): Promise<DonationProjectionRecord | undefined> {
    const rows = await this.tx.$queryRaw<DonationProjectionRow[]>`
      SELECT "donation_id"::text AS "donation_id", "aggregate_version", "source_event_at", "listing_status",
             "category_code", "quantity", "unit", "collection_deadline", "pickup_window_from", "pickup_window_to",
             "handling_storage_tags", "approx_lat", "approx_lng", "approx_precision_meters"
        FROM "matching"."donation_projection"
       WHERE "donation_id" = ${donationId}::uuid`;
    const row = rows[0];
    return row === undefined ? undefined : toDonationProjectionRecord(row);
  }

  /**
   * Creates or replaces the row only when `incoming.aggregateVersion` is strictly greater than the stored
   * one (FR-003). `mergeIfNewer` decides first. The SQL then repeats the guard in the `ON CONFLICT ... WHERE`
   * clause, so two racing transactions cannot let an older version overwrite a newer one whatever the
   * commit order. A stale or duplicate event returns `applied: false` and changes nothing.
   */
  async upsertIfNewer(
    incoming: DonationProjectionRecord,
  ): Promise<UpsertResult> {
    const stored = await this.findById(incoming.donationId);
    if (mergeIfNewer(stored, incoming) !== incoming) {
      return { applied: false };
    }
    const rows = await this.tx.$queryRaw<{ donation_id: string }[]>`
      INSERT INTO "matching"."donation_projection" AS dp (
        "donation_id", "aggregate_version", "source_event_at", "listing_status", "category_code", "quantity",
        "unit", "collection_deadline", "pickup_window_from", "pickup_window_to", "handling_storage_tags",
        "approx_lat", "approx_lng", "approx_precision_meters", "updated_at"
      ) VALUES (
        ${incoming.donationId}::uuid, ${incoming.aggregateVersion}, ${incoming.sourceEventAt}::timestamptz,
        ${incoming.listingStatus}, ${incoming.categoryCode}, ${incoming.quantity}, ${incoming.unit},
        ${incoming.collectionDeadline}::timestamptz, ${incoming.pickupWindow.from}::timestamptz,
        ${incoming.pickupWindow.to}::timestamptz, ${[...incoming.handlingStorageTags]}::text[],
        ${incoming.approxLat}, ${incoming.approxLng}, ${incoming.approxPrecisionMeters}, now()
      )
      ON CONFLICT ("donation_id") DO UPDATE SET
        "aggregate_version" = EXCLUDED."aggregate_version",
        "source_event_at" = EXCLUDED."source_event_at",
        "listing_status" = EXCLUDED."listing_status",
        "category_code" = EXCLUDED."category_code",
        "quantity" = EXCLUDED."quantity",
        "unit" = EXCLUDED."unit",
        "collection_deadline" = EXCLUDED."collection_deadline",
        "pickup_window_from" = EXCLUDED."pickup_window_from",
        "pickup_window_to" = EXCLUDED."pickup_window_to",
        "handling_storage_tags" = EXCLUDED."handling_storage_tags",
        "approx_lat" = EXCLUDED."approx_lat",
        "approx_lng" = EXCLUDED."approx_lng",
        "approx_precision_meters" = EXCLUDED."approx_precision_meters",
        "updated_at" = now()
      WHERE dp."aggregate_version" < EXCLUDED."aggregate_version"
      RETURNING "donation_id"::text AS "donation_id"`;
    return { applied: rows.length > 0 };
  }

  /**
   * Reservable listings that match every supplied filter (FR-010 to FR-016), ordered by collection deadline
   * then donation id, with keyset pagination. Reservable here is the projection's own copy of status and
   * deadline: a display convenience, never the authorization Reservation performs (A-02, DO-003).
   */
  async searchMarketplace(
    filters: MarketplaceSearchFilters,
  ): Promise<MarketplacePage> {
    const rows = await searchMarketplaceRows(this.tx, filters);
    const hasMore = rows.length > filters.limit;
    const page = hasMore ? rows.slice(0, filters.limit) : rows;
    const items = page.map(toDonationProjectionRecord);
    const last = items[items.length - 1];
    return {
      items,
      next:
        hasMore && last !== undefined
          ? {
              collectionDeadline: new Date(last.collectionDeadline),
              donationId: last.donationId,
            }
          : null,
    };
  }
}
