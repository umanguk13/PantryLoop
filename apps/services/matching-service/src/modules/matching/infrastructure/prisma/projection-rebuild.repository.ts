import type { ServiceAreaSummary } from "../../domain/snapshot-types.ts";
import type { MatchingTx } from "./client.ts";
import type { DonationProjectionRecord } from "./donation-projection.repository.ts";
import { toIso } from "./geo-query.ts";
import {
  polygonWkt,
  type NgoProjectionRecord,
} from "./ngo-projection.repository.ts";

/** Which projection a rebuild covers. Stored as is in `projection_rebuild_state.projection_kind`. */
export type ProjectionKind = "donation" | "organization";

export type RebuildStatus = "RUNNING" | "COMPLETED";

/** Resume state of one projection kind (FR-007). */
export interface RebuildState {
  readonly kind: ProjectionKind;
  readonly status: RebuildStatus;
  /** Last successfully committed cursor. Null means the next page is the first one. */
  readonly cursor: string | null;
  readonly rowsApplied: number;
  readonly rowsSkipped: number;
  readonly batches: number;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
}

interface StateRow {
  projection_kind: string;
  status: string;
  cursor: string | null;
  rows_applied: number;
  rows_skipped: number;
  batches: number;
  started_at: Date | string;
  updated_at: Date | string;
  completed_at: Date | string | null;
}

export interface ReplaceResult {
  /** Rows written. */
  readonly applied: number;
  /** Rows left alone: the stored row had a higher version, or the record could not be stored. */
  readonly skipped: number;
}

function toState(row: StateRow): RebuildState {
  return {
    kind: row.projection_kind as ProjectionKind,
    status: row.status as RebuildStatus,
    cursor: row.cursor,
    rowsApplied: row.rows_applied,
    rowsSkipped: row.rows_skipped,
    batches: row.batches,
    startedAt: toIso(row.started_at),
    updatedAt: toIso(row.updated_at),
    completedAt: row.completed_at === null ? null : toIso(row.completed_at),
  };
}

const isLat = (value: number): boolean =>
  Number.isFinite(value) && value >= -90 && value <= 90;
const isLng = (value: number): boolean =>
  Number.isFinite(value) && value >= -180 && value <= 180;

/** True when every service area can be stored. A bad area skips its NGO instead of failing the whole batch. */
function areasAreStorable(areas: readonly ServiceAreaSummary[]): boolean {
  for (const area of areas) {
    if (area.kind === "RADIUS") {
      if (
        !isLat(area.centerLat) ||
        !isLng(area.centerLng) ||
        !Number.isFinite(area.radiusMeters) ||
        area.radiusMeters <= 0
      ) {
        return false;
      }
    } else {
      try {
        polygonWkt(area.vertices);
      } catch {
        return false;
      }
    }
  }
  return true;
}

/**
 * Writes of the projection rebuild (task 8.2, FR-007). Runs on the unit-of-work transaction, so a batch of
 * rows and the cursor advance commit together or not at all.
 *
 * `replace*` differs from the event path (`upsertIfNewer`, strictly greater): a snapshot at the SAME version
 * replaces the row. Events carry only the changed fields, so a row can reach version N from patches while
 * other fields are still stale. The snapshot at version N is the complete state, and it must win. A snapshot
 * with a LOWER version than the stored row never overwrites it (the row has seen a newer event).
 */
export class ProjectionRebuildRepository {
  private readonly tx: MatchingTx;

  constructor(tx: MatchingTx) {
    this.tx = tx;
  }

  /** Reads the state row of `kind` and locks it until the transaction ends. */
  async lockState(kind: ProjectionKind): Promise<RebuildState | undefined> {
    const rows = await this.tx.$queryRaw<StateRow[]>`
      SELECT "projection_kind", "status", "cursor", "rows_applied", "rows_skipped", "batches",
             "started_at", "updated_at", "completed_at"
        FROM "matching"."projection_rebuild_state"
       WHERE "projection_kind" = ${kind}
         FOR UPDATE`;
    const row = rows[0];
    return row === undefined ? undefined : toState(row);
  }

  /** Reads the state row without locking it. */
  async findState(kind: ProjectionKind): Promise<RebuildState | undefined> {
    const rows = await this.tx.$queryRaw<StateRow[]>`
      SELECT "projection_kind", "status", "cursor", "rows_applied", "rows_skipped", "batches",
             "started_at", "updated_at", "completed_at"
        FROM "matching"."projection_rebuild_state"
       WHERE "projection_kind" = ${kind}`;
    const row = rows[0];
    return row === undefined ? undefined : toState(row);
  }

  /** Starts a fresh run: RUNNING, no cursor, counters at zero. Replaces any earlier state of `kind`. */
  async startRun(kind: ProjectionKind, now: Date): Promise<void> {
    const at = now.toISOString();
    await this.tx.$queryRaw`
      INSERT INTO "matching"."projection_rebuild_state"
        ("projection_kind", "status", "cursor", "rows_applied", "rows_skipped", "batches", "started_at",
         "updated_at", "completed_at")
      VALUES (${kind}, 'RUNNING', NULL, 0, 0, 0, ${at}::timestamptz, ${at}::timestamptz, NULL)
      ON CONFLICT ("projection_kind") DO UPDATE SET
        "status" = 'RUNNING', "cursor" = NULL, "rows_applied" = 0, "rows_skipped" = 0, "batches" = 0,
        "started_at" = EXCLUDED."started_at", "updated_at" = EXCLUDED."updated_at", "completed_at" = NULL
      RETURNING "projection_kind"`;
  }

  /** Records one committed batch: the cursor to resume from and the counters. */
  async advance(
    kind: ProjectionKind,
    cursor: string,
    batch: ReplaceResult,
    now: Date,
  ): Promise<void> {
    await this.tx.$queryRaw`
      UPDATE "matching"."projection_rebuild_state"
         SET "cursor" = ${cursor}, "rows_applied" = "rows_applied" + ${batch.applied},
             "rows_skipped" = "rows_skipped" + ${batch.skipped}, "batches" = "batches" + 1,
             "updated_at" = ${now.toISOString()}::timestamptz
       WHERE "projection_kind" = ${kind}
      RETURNING "projection_kind"`;
  }

  /** Records the last batch and marks the run COMPLETED (cursor cleared). */
  async complete(
    kind: ProjectionKind,
    batch: ReplaceResult,
    now: Date,
  ): Promise<void> {
    await this.tx.$queryRaw`
      UPDATE "matching"."projection_rebuild_state"
         SET "status" = 'COMPLETED', "cursor" = NULL, "rows_applied" = "rows_applied" + ${batch.applied},
             "rows_skipped" = "rows_skipped" + ${batch.skipped}, "batches" = "batches" + 1,
             "updated_at" = ${now.toISOString()}::timestamptz, "completed_at" = ${now.toISOString()}::timestamptz
       WHERE "projection_kind" = ${kind}
      RETURNING "projection_kind"`;
  }

  async replaceDonations(
    records: readonly DonationProjectionRecord[],
    clientSkipped: number,
  ): Promise<ReplaceResult> {
    let applied = 0;
    for (const record of records) {
      const rows = await this.tx.$queryRaw<{ donation_id: string }[]>`
        INSERT INTO "matching"."donation_projection" AS dp (
          "donation_id", "aggregate_version", "source_event_at", "listing_status", "category_code", "quantity",
          "unit", "collection_deadline", "pickup_window_from", "pickup_window_to", "handling_storage_tags",
          "approx_lat", "approx_lng", "approx_precision_meters", "updated_at"
        ) VALUES (
          ${record.donationId}::uuid, ${record.aggregateVersion}, ${record.sourceEventAt}::timestamptz,
          ${record.listingStatus}, ${record.categoryCode}, ${record.quantity}, ${record.unit},
          ${record.collectionDeadline}::timestamptz, ${record.pickupWindow.from}::timestamptz,
          ${record.pickupWindow.to}::timestamptz, ${[...record.handlingStorageTags]}::text[],
          ${record.approxLat}, ${record.approxLng}, ${record.approxPrecisionMeters}, now()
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
        WHERE dp."aggregate_version" <= EXCLUDED."aggregate_version"
        RETURNING "donation_id"::text AS "donation_id"`;
      if (rows.length > 0) applied += 1;
    }
    return {
      applied,
      skipped: clientSkipped + (records.length - applied),
    };
  }

  async replaceNgos(
    records: readonly NgoProjectionRecord[],
    clientSkipped: number,
  ): Promise<ReplaceResult> {
    let applied = 0;
    let unstorable = 0;
    for (const record of records) {
      if (!areasAreStorable(record.serviceAreas)) {
        unstorable += 1;
        continue;
      }
      const rows = await this.tx.$queryRaw<{ organization_id: string }[]>`
        INSERT INTO "matching"."ngo_projection" AS np (
          "organization_id", "aggregate_version", "source_event_at", "verification_status",
          "capability_set_version", "capability_codes", "capacity_value", "capacity_unit", "readiness_flag",
          "updated_at"
        ) VALUES (
          ${record.organizationId}::uuid, ${record.aggregateVersion}, ${record.sourceEventAt}::timestamptz,
          ${record.verificationStatus}, ${record.capabilitySetVersion ?? null}::int,
          ${[...record.capabilityCodes]}::text[], ${record.capacityValue ?? null}::float8,
          ${record.capacityUnit ?? null}::text, ${record.readinessFlag ?? null}::boolean, now()
        )
        ON CONFLICT ("organization_id") DO UPDATE SET
          "aggregate_version" = EXCLUDED."aggregate_version",
          "source_event_at" = EXCLUDED."source_event_at",
          "verification_status" = EXCLUDED."verification_status",
          "capability_set_version" = EXCLUDED."capability_set_version",
          "capability_codes" = EXCLUDED."capability_codes",
          "capacity_value" = EXCLUDED."capacity_value",
          "capacity_unit" = EXCLUDED."capacity_unit",
          "readiness_flag" = EXCLUDED."readiness_flag",
          "updated_at" = now()
        WHERE np."aggregate_version" <= EXCLUDED."aggregate_version"
        RETURNING "organization_id"::text AS "organization_id"`;
      if (rows.length === 0) continue;
      applied += 1;
      await this.replaceServiceAreas(
        record.organizationId,
        record.serviceAreas,
      );
    }
    return {
      applied,
      skipped:
        clientSkipped + unstorable + (records.length - unstorable - applied),
    };
  }

  private async replaceServiceAreas(
    organizationId: string,
    areas: readonly ServiceAreaSummary[],
  ): Promise<void> {
    await this.tx.$queryRaw`DELETE FROM "matching"."ngo_projection_service_area"
      WHERE "organization_id" = ${organizationId}::uuid RETURNING "id"::text AS "id"`;
    for (const area of areas) {
      if (area.kind === "RADIUS") {
        await this.tx
          .$queryRaw`INSERT INTO "matching"."ngo_projection_service_area"
          ("organization_id", "kind", "center_lat", "center_lng", "radius_meters")
          VALUES (${organizationId}::uuid, 'RADIUS', ${area.centerLat}, ${area.centerLng}, ${area.radiusMeters})
          RETURNING "id"::text AS "id"`;
      } else {
        const wkt = polygonWkt(area.vertices);
        await this.tx
          .$queryRaw`INSERT INTO "matching"."ngo_projection_service_area"
          ("organization_id", "kind", "polygon")
          VALUES (${organizationId}::uuid, 'POLYGON', public.ST_GeogFromText('SRID=4326;' || ${wkt}::text))
          RETURNING "id"::text AS "id"`;
      }
    }
  }
}
