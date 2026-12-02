import { mergeIfNewer } from "../../domain/projection-merge.ts";
import type { VersionedProjection } from "../../domain/projection-merge.ts";
import type {
  GeoPoint,
  OrganizationSnapshot,
  ServiceAreaSummary,
  VerificationStatus,
} from "../../domain/snapshot-types.ts";
import type { MatchingTx } from "./client.ts";
import { toIso } from "./geo-query.ts";
import type { UpsertResult } from "./donation-projection.repository.ts";

/**
 * An NGO projection row (FR-002): verification status, active service areas and capabilities. No private
 * contact or private location data exists in this service (PRV-001).
 */
export interface NgoProjectionRecord extends OrganizationSnapshot {
  /** Occurrence time of the source event, ISO 8601 UTC. */
  readonly sourceEventAt: string;
  /** Capability_Set version of the Organization service (FR-002). */
  readonly capabilitySetVersion?: number;
}

/** Thrown when a service area cannot be stored (non-finite or out-of-range coordinates, short ring). */
export class InvalidServiceAreaError extends Error {
  constructor(reason: string) {
    super(`Invalid service area: ${reason}`);
    this.name = "InvalidServiceAreaError";
  }
}

interface NgoRow {
  organization_id: string;
  aggregate_version: number;
  source_event_at: Date | string;
  verification_status: string;
  capability_set_version: number | null;
  capability_codes: string[] | null;
  capacity_value: number | null;
  capacity_unit: string | null;
  readiness_flag: boolean | null;
}

interface AreaRow {
  organization_id: string;
  kind: string;
  center_lat: number | null;
  center_lng: number | null;
  radius_meters: number | null;
  polygon_geojson: string | null;
}

const VERIFICATION_STATUSES: ReadonlySet<string> = new Set([
  "PENDING",
  "VERIFIED",
  "REJECTED",
  "SUSPENDED",
]);

const isLat = (value: number): boolean =>
  Number.isFinite(value) && value >= -90 && value <= 90;
const isLng = (value: number): boolean =>
  Number.isFinite(value) && value >= -180 && value <= 180;

/**
 * WKT of a closed polygon ring from an open ring of vertices, longitude first. Built only from validated
 * finite numbers and passed to PostGIS as a bound parameter, never spliced into SQL text.
 */
export function polygonWkt(vertices: readonly GeoPoint[]): string {
  if (vertices.length < 3) {
    throw new InvalidServiceAreaError("a polygon needs at least 3 vertices");
  }
  for (const vertex of vertices) {
    if (!isLat(vertex.lat) || !isLng(vertex.lng)) {
      throw new InvalidServiceAreaError("a vertex is out of range");
    }
  }
  const ring = [...vertices, vertices[0] as GeoPoint];
  return `POLYGON((${ring.map((v) => `${String(v.lng)} ${String(v.lat)}`).join(", ")}))`;
}

function validateRadius(
  area: Extract<ServiceAreaSummary, { kind: "RADIUS" }>,
): void {
  if (
    !isLat(area.centerLat) ||
    !isLng(area.centerLng) ||
    !Number.isFinite(area.radiusMeters) ||
    area.radiusMeters <= 0
  ) {
    throw new InvalidServiceAreaError("a radius area has invalid values");
  }
}

function parsePolygon(geojson: string): GeoPoint[] {
  const parsed = JSON.parse(geojson) as { coordinates?: number[][][] };
  const ring = parsed.coordinates?.[0] ?? [];
  // GeoJSON repeats the first vertex at the end. The domain type uses an open ring.
  const open = ring.length > 1 ? ring.slice(0, -1) : ring;
  return open.map(([lng, lat]) => ({ lat: lat as number, lng: lng as number }));
}

function toServiceArea(row: AreaRow): ServiceAreaSummary {
  if (row.kind === "POLYGON" && row.polygon_geojson !== null) {
    return { kind: "POLYGON", vertices: parsePolygon(row.polygon_geojson) };
  }
  return {
    kind: "RADIUS",
    centerLat: row.center_lat as number,
    centerLng: row.center_lng as number,
    radiusMeters: row.radius_meters as number,
  };
}

function toRecord(
  row: NgoRow,
  areas: readonly ServiceAreaSummary[],
): NgoProjectionRecord {
  if (!VERIFICATION_STATUSES.has(row.verification_status)) {
    // The CHECK constraint makes this unreachable. It keeps the cast below honest.
    throw new Error("Unknown verification status in NGO projection");
  }
  return {
    organizationId: row.organization_id,
    aggregateVersion: row.aggregate_version,
    sourceEventAt: toIso(row.source_event_at),
    organizationType: "NGO",
    verificationStatus: row.verification_status as VerificationStatus,
    serviceAreas: areas,
    capabilityCodes: row.capability_codes ?? [],
    ...(row.capability_set_version === null
      ? {}
      : { capabilitySetVersion: row.capability_set_version }),
    ...(row.capacity_value === null
      ? {}
      : { capacityValue: row.capacity_value }),
    ...(row.capacity_unit === null ? {} : { capacityUnit: row.capacity_unit }),
    ...(row.readiness_flag === null
      ? {}
      : { readinessFlag: row.readiness_flag }),
  };
}

/** Projection of one NGO organization for discovery and ranking (FR-002, FR-004). */
export class NgoProjectionRepository {
  private readonly tx: MatchingTx;

  constructor(tx: MatchingTx) {
    this.tx = tx;
  }

  async findById(
    organizationId: string,
  ): Promise<NgoProjectionRecord | undefined> {
    const rows = await this.tx.$queryRaw<NgoRow[]>`
      SELECT "organization_id"::text AS "organization_id", "aggregate_version", "source_event_at",
             "verification_status", "capability_set_version", "capability_codes", "capacity_value",
             "capacity_unit", "readiness_flag"
        FROM "matching"."ngo_projection"
       WHERE "organization_id" = ${organizationId}::uuid`;
    const row = rows[0];
    if (row === undefined) return undefined;
    const areas = await this.areasOf([organizationId]);
    return toRecord(row, areas.get(organizationId) ?? []);
  }

  /** VERIFIED NGOs in organization-id order, for recommendations. Keyset pagination on the id. */
  async listVerified(options: {
    readonly limit: number;
    readonly afterOrganizationId?: string;
  }): Promise<readonly NgoProjectionRecord[]> {
    if (!Number.isInteger(options.limit) || options.limit < 1) {
      throw new RangeError("limit must be a positive integer");
    }
    const after = options.afterOrganizationId ?? null;
    const rows = await this.tx.$queryRaw<NgoRow[]>`
      SELECT "organization_id"::text AS "organization_id", "aggregate_version", "source_event_at",
             "verification_status", "capability_set_version", "capability_codes", "capacity_value",
             "capacity_unit", "readiness_flag"
        FROM "matching"."ngo_projection"
       WHERE "verification_status" = 'VERIFIED'
         AND (${after}::uuid IS NULL OR "organization_id" > ${after}::uuid)
       ORDER BY "organization_id" ASC
       LIMIT ${options.limit}`;
    const areas = await this.areasOf(rows.map((row) => row.organization_id));
    return rows.map((row) =>
      toRecord(row, areas.get(row.organization_id) ?? []),
    );
  }

  /**
   * Creates or replaces the NGO row and its service areas only when `incoming.aggregateVersion` is strictly
   * greater than the stored one (FR-004). The version guard is repeated in the SQL (see
   * `DonationProjectionRepository.upsertIfNewer`). The service areas are replaced in the same transaction.
   */
  async upsertIfNewer(incoming: NgoProjectionRecord): Promise<UpsertResult> {
    // Validate before any write so a bad area never leaves a half-written projection.
    for (const area of incoming.serviceAreas) {
      if (area.kind === "RADIUS") validateRadius(area);
      else polygonWkt(area.vertices);
    }
    const stored = await this.tx.$queryRaw<{ aggregate_version: number }[]>`
      SELECT "aggregate_version" FROM "matching"."ngo_projection"
       WHERE "organization_id" = ${incoming.organizationId}::uuid`;
    const storedVersion = stored[0];
    const storedProjection: VersionedProjection | undefined =
      storedVersion === undefined
        ? undefined
        : { aggregateVersion: storedVersion.aggregate_version };
    if (
      mergeIfNewer<VersionedProjection>(storedProjection, incoming) !== incoming
    ) {
      return { applied: false };
    }
    const rows = await this.tx.$queryRaw<{ organization_id: string }[]>`
      INSERT INTO "matching"."ngo_projection" AS np (
        "organization_id", "aggregate_version", "source_event_at", "verification_status",
        "capability_set_version", "capability_codes", "capacity_value", "capacity_unit", "readiness_flag",
        "updated_at"
      ) VALUES (
        ${incoming.organizationId}::uuid, ${incoming.aggregateVersion}, ${incoming.sourceEventAt}::timestamptz,
        ${incoming.verificationStatus}, ${incoming.capabilitySetVersion ?? null}::int,
        ${[...incoming.capabilityCodes]}::text[], ${incoming.capacityValue ?? null}::float8,
        ${incoming.capacityUnit ?? null}::text, ${incoming.readinessFlag ?? null}::boolean, now()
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
      WHERE np."aggregate_version" < EXCLUDED."aggregate_version"
      RETURNING "organization_id"::text AS "organization_id"`;
    if (rows.length === 0) return { applied: false };
    await this.replaceServiceAreas(
      incoming.organizationId,
      incoming.serviceAreas,
    );
    return { applied: true };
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

  private async areasOf(
    organizationIds: readonly string[],
  ): Promise<Map<string, ServiceAreaSummary[]>> {
    const result = new Map<string, ServiceAreaSummary[]>();
    if (organizationIds.length === 0) return result;
    const rows = await this.tx.$queryRaw<AreaRow[]>`
      SELECT "organization_id"::text AS "organization_id", "kind", "center_lat", "center_lng", "radius_meters",
             public.ST_AsGeoJSON("polygon") AS "polygon_geojson"
        FROM "matching"."ngo_projection_service_area"
       WHERE "organization_id" = ANY(${[...organizationIds]}::uuid[])
       ORDER BY "organization_id", "id"`;
    for (const row of rows) {
      const list = result.get(row.organization_id) ?? [];
      list.push(toServiceArea(row));
      result.set(row.organization_id, list);
    }
    return result;
  }
}
