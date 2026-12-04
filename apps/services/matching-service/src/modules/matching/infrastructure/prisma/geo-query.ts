import { Prisma } from "./generated/client.ts";
import type { MatchingTx } from "./client.ts";

/**
 * The marketplace filter and PostGIS distance query (design.md, "PostGIS geo query"; FR-010 to FR-016).
 * Every caller value is a bound parameter. SQL text is assembled only from the fixed fragments in this file,
 * never by concatenating caller input. Rows contain approximate public data only (FR-017).
 */

/** Raw row of `donation_projection` as returned by the driver. Public-safe columns only. */
export interface DonationProjectionRow {
  donation_id: string;
  aggregate_version: number;
  source_event_at: Date | string;
  listing_status: string;
  category_code: string;
  quantity: number;
  unit: string;
  collection_deadline: Date | string;
  pickup_window_from: Date | string;
  pickup_window_to: Date | string;
  handling_storage_tags: string[] | null;
  approx_lat: number;
  approx_lng: number;
  approx_precision_meters: number;
}

/** ISO 8601 UTC string of a driver timestamp (Date or string). */
export function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export type MarketplaceGeoFilter =
  | {
      readonly center: { readonly lat: number; readonly lng: number };
      /** Meters. `ST_DWithin` is inclusive at exactly this distance. */
      readonly radiusMeters: number;
    }
  | {
      /** The caller NGO's own mirrored service areas (FR-012). */
      readonly withinOwnServiceAreasOf: string;
    };

export interface MarketplaceSearchFilters {
  /** "Now" for the reservable check. Injected so tests are deterministic. */
  readonly asOf: Date;
  readonly categoryCodes?: readonly string[];
  readonly geo?: MarketplaceGeoFilter;
  /** The listing's usable window must overlap [from, to] (FR-013). */
  readonly pickupWindow?: { readonly from: Date; readonly to: Date };
  readonly quantity?: { readonly min?: number; readonly max?: number };
  /** The listing's tags must be a superset of these (FR-015). */
  readonly requiredHandlingStorageTags?: readonly string[];
  /** Keyset cursor: only rows after this position in (collection_deadline, donation_id) order. */
  readonly after?: {
    readonly collectionDeadline: Date;
    readonly donationId: string;
  };
  /** Page size. One extra row is fetched to detect a next page. */
  readonly limit: number;
}

const POINT_WGS84 = (lng: number, lat: number): Prisma.Sql =>
  Prisma.sql`public.ST_SetSRID(public.ST_MakePoint(${lng}::float8, ${lat}::float8), 4326)::public.geography`;

/**
 * Builds the WHERE conditions. The first two are the design's reservable predicate. Each supplied filter
 * adds one condition and all are combined with AND (FR-016).
 */
export function buildMarketplaceConditions(
  filters: MarketplaceSearchFilters,
): Prisma.Sql[] {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`dp."listing_status" = 'PUBLISHED'`,
    Prisma.sql`dp."collection_deadline" > ${filters.asOf}::timestamptz`,
  ];
  if (filters.categoryCodes !== undefined) {
    conditions.push(
      Prisma.sql`dp."category_code" = ANY(${[...filters.categoryCodes]}::text[])`,
    );
  }
  if (filters.geo !== undefined) {
    const geo = filters.geo;
    if ("center" in geo) {
      conditions.push(
        Prisma.sql`public.ST_DWithin(dp."approx_location", ${POINT_WGS84(geo.center.lng, geo.center.lat)}, ${geo.radiusMeters}::float8)`,
      );
    } else {
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM "matching"."ngo_projection_service_area" sa
         WHERE sa."organization_id" = ${geo.withinOwnServiceAreasOf}::uuid
           AND (
             (sa."kind" = 'RADIUS' AND public.ST_DWithin(
                dp."approx_location",
                public.ST_SetSRID(public.ST_MakePoint(sa."center_lng", sa."center_lat"), 4326)::public.geography,
                sa."radius_meters"))
             OR (sa."kind" = 'POLYGON' AND public.ST_Covers(sa."polygon", dp."approx_location"))
           ))`);
    }
  }
  if (filters.pickupWindow !== undefined) {
    // The usable window of a listing ends at the earlier of its pickup window end and its collection deadline.
    conditions.push(
      Prisma.sql`dp."pickup_window_from" <= ${filters.pickupWindow.to}::timestamptz
        AND LEAST(dp."pickup_window_to", dp."collection_deadline") >= ${filters.pickupWindow.from}::timestamptz`,
    );
  }
  if (filters.quantity?.min !== undefined) {
    conditions.push(
      Prisma.sql`dp."quantity" >= ${filters.quantity.min}::float8`,
    );
  }
  if (filters.quantity?.max !== undefined) {
    conditions.push(
      Prisma.sql`dp."quantity" <= ${filters.quantity.max}::float8`,
    );
  }
  if (filters.requiredHandlingStorageTags !== undefined) {
    conditions.push(
      Prisma.sql`dp."handling_storage_tags" @> ${[...filters.requiredHandlingStorageTags]}::text[]`,
    );
  }
  if (filters.after !== undefined) {
    conditions.push(
      Prisma.sql`(dp."collection_deadline", dp."donation_id") > (${filters.after.collectionDeadline}::timestamptz, ${filters.after.donationId}::uuid)`,
    );
  }
  return conditions;
}

/** Runs the marketplace query. Returns up to `limit + 1` rows so the caller can detect a next page. */
export async function searchMarketplaceRows(
  tx: MatchingTx,
  filters: MarketplaceSearchFilters,
): Promise<DonationProjectionRow[]> {
  if (!Number.isInteger(filters.limit) || filters.limit < 1) {
    throw new RangeError("limit must be a positive integer");
  }
  const where = Prisma.join(buildMarketplaceConditions(filters), " AND ");
  return tx.$queryRaw<DonationProjectionRow[]>(Prisma.sql`
    SELECT dp."donation_id"::text AS "donation_id", dp."aggregate_version", dp."source_event_at",
           dp."listing_status", dp."category_code", dp."quantity", dp."unit", dp."collection_deadline",
           dp."pickup_window_from", dp."pickup_window_to", dp."handling_storage_tags",
           dp."approx_lat", dp."approx_lng", dp."approx_precision_meters"
      FROM "matching"."donation_projection" dp
     WHERE ${where}
     ORDER BY dp."collection_deadline" ASC, dp."donation_id" ASC
     LIMIT ${filters.limit + 1}`);
}
