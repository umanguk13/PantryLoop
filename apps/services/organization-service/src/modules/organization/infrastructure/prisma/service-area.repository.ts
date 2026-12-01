/**
 * Service area repository (FR-032, FR-067). RADIUS rows use plain columns. POLYGON rows use the
 * PostGIS `geography(Polygon,4326)` column, written and read through parameterized raw SQL
 * (`Prisma.sql`: every value is a bound parameter; the WKT text is itself a bound parameter).
 *
 * The RADIUS containment expression matches the expression GiST index in the migration
 * (`service_area_center_gist_idx`) so the index is usable.
 */
import { Prisma } from "../../../../generated/prisma/client.ts";
import type {
  GeoPoint,
  ServiceAreaGeometry,
} from "../../domain/service-area.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { Db } from "./repository-support.ts";

export type ServiceAreaRecord =
  | {
      readonly id: string;
      readonly organizationId: string;
      readonly kind: "RADIUS";
      readonly center: GeoPoint;
      readonly radiusMeters: number;
      readonly active: boolean;
      readonly createdAt: Date;
    }
  | {
      readonly id: string;
      readonly organizationId: string;
      readonly kind: "POLYGON";
      readonly vertices: readonly GeoPoint[];
      readonly active: boolean;
      readonly createdAt: Date;
    };

interface ServiceAreaRow {
  readonly id: string;
  readonly organization_id: string;
  readonly kind: string;
  readonly center_lat: number | null;
  readonly center_lng: number | null;
  readonly radius_meters: number | null;
  readonly active: boolean;
  readonly created_at: Date;
  /** GeoJSON text of the polygon, null for RADIUS. */
  readonly polygon_geojson: string | null;
}

/** Column list shared by every raw read. A fragment with no user input. */
const SELECT_COLUMNS = Prisma.sql`
  "id", "organization_id", "kind", "center_lat", "center_lng", "radius_meters", "active", "created_at",
  public.ST_AsGeoJSON("polygon")::text AS "polygon_geojson"`;

/** Closed WKT ring, "lng lat" order. Throws on non-finite input before any SQL is built. */
function toPolygonWkt(vertices: readonly GeoPoint[]): string {
  const ring = vertices.map((vertex) => {
    if (!Number.isFinite(vertex.lat) || !Number.isFinite(vertex.lng)) {
      throw new RangeError("Polygon vertex coordinates must be finite numbers");
    }
    return `${vertex.lng} ${vertex.lat}`;
  });
  const first = ring[0];
  if (first === undefined || ring.length < 3) {
    throw new RangeError("Polygon needs at least 3 vertices");
  }
  if (ring[ring.length - 1] !== first) {
    ring.push(first);
  }
  return `POLYGON((${ring.join(",")}))`;
}

function toRecord(row: ServiceAreaRow): ServiceAreaRecord {
  if (
    row.kind === "RADIUS" &&
    row.center_lat !== null &&
    row.center_lng !== null &&
    row.radius_meters !== null
  ) {
    return {
      id: row.id,
      organizationId: row.organization_id,
      kind: "RADIUS",
      center: { lat: row.center_lat, lng: row.center_lng },
      radiusMeters: row.radius_meters,
      active: row.active,
      createdAt: row.created_at,
    };
  }
  if (row.kind === "POLYGON" && row.polygon_geojson !== null) {
    const parsed = JSON.parse(row.polygon_geojson) as {
      coordinates: number[][][];
    };
    const ring = parsed.coordinates[0] ?? [];
    // GeoJSON rings repeat the first vertex at the end; the domain shape does not.
    const vertices = ring
      .slice(0, -1)
      .map(([lng, lat]) => ({ lat: lat as number, lng: lng as number }));
    return {
      id: row.id,
      organizationId: row.organization_id,
      kind: "POLYGON",
      vertices,
      active: row.active,
      createdAt: row.created_at,
    };
  }
  throw new Error("service_area row violates the geometry shape constraint");
}

export class ServiceAreaRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  /** Geometry must already be validated by `validateServiceArea`. Returns the new id. */
  public async create(
    scope: TenantScope,
    geometry: ServiceAreaGeometry,
  ): Promise<string> {
    if (geometry.kind === "RADIUS") {
      const created = await this.db.serviceArea.create({
        data: {
          organizationId: scope.organizationId,
          kind: "RADIUS",
          centerLat: geometry.center.lat,
          centerLng: geometry.center.lng,
          radiusMeters: geometry.radiusMeters,
        },
        select: { id: true },
      });
      return created.id;
    }
    const wkt = toPolygonWkt(geometry.vertices);
    const rows = await this.db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      INSERT INTO "service_area" ("organization_id", "kind", "polygon")
      VALUES (${scope.organizationId}::uuid, 'POLYGON', public.ST_GeogFromText(${wkt}))
      RETURNING "id"::text AS "id"`);
    const row = rows[0];
    if (row === undefined) {
      throw new Error("service_area insert returned no row");
    }
    return row.id;
  }

  public async findById(
    scope: TenantScope,
    serviceAreaId: string,
  ): Promise<ServiceAreaRecord | null> {
    const rows = await this.db.$queryRaw<ServiceAreaRow[]>(Prisma.sql`
      SELECT ${SELECT_COLUMNS}
      FROM "service_area"
      WHERE "id" = ${serviceAreaId}::uuid AND "organization_id" = ${scope.organizationId}::uuid`);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  public async list(scope: TenantScope): Promise<readonly ServiceAreaRecord[]> {
    const rows = await this.db.$queryRaw<ServiceAreaRow[]>(Prisma.sql`
      SELECT ${SELECT_COLUMNS}
      FROM "service_area"
      WHERE "organization_id" = ${scope.organizationId}::uuid
      ORDER BY "created_at" ASC, "id" ASC`);
    return rows.map(toRecord);
  }

  public async countActive(scope: TenantScope): Promise<number> {
    return this.db.serviceArea.count({
      where: { organizationId: scope.organizationId, active: true },
    });
  }

  /** Soft deactivation. Returns false when the area is not in this tenant or already inactive. */
  public async deactivate(
    scope: TenantScope,
    serviceAreaId: string,
  ): Promise<boolean> {
    const result = await this.db.serviceArea.updateMany({
      where: {
        id: serviceAreaId,
        organizationId: scope.organizationId,
        active: true,
      },
      data: { active: false },
    });
    return result.count === 1;
  }

  /** Active areas of THIS organization that cover the point. */
  public async findActiveCoveringPoint(
    scope: TenantScope,
    point: GeoPoint,
  ): Promise<readonly ServiceAreaRecord[]> {
    assertFinitePoint(point);
    const rows = await this.db.$queryRaw<ServiceAreaRow[]>(Prisma.sql`
      SELECT ${SELECT_COLUMNS}
      FROM "service_area"
      WHERE "organization_id" = ${scope.organizationId}::uuid
        AND "active" = true
        AND ${coversPoint(point)}`);
    return rows.map(toRecord);
  }

  /** Internal_API snapshots: active areas of the given organizations, oldest first. */
  public async listActiveForOrganizationsForInternal(
    organizationIds: readonly string[],
  ): Promise<readonly ServiceAreaRecord[]> {
    if (organizationIds.length === 0) return [];
    const rows = await this.db.$queryRaw<ServiceAreaRow[]>(Prisma.sql`
      SELECT ${SELECT_COLUMNS}
      FROM "service_area"
      WHERE "organization_id" = ANY(${[...organizationIds]}::uuid[])
        AND "active" = true
      ORDER BY "created_at" ASC, "id" ASC`);
    return rows.map(toRecord);
  }

  /**
   * Internal_API: active areas of VERIFIED organizations of one type that cover the point
   * (for example NGOs able to receive at a pickup location). Returns areas only, no profile data.
   */
  public async findActiveCoveringPointForInternal(
    point: GeoPoint,
    organizationType: "NGO" | "DELIVERY_PARTNER",
    limit: number,
  ): Promise<readonly ServiceAreaRecord[]> {
    assertFinitePoint(point);
    const boundedLimit = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const rows = await this.db.$queryRaw<ServiceAreaRow[]>(Prisma.sql`
      SELECT ${SELECT_COLUMNS}
      FROM "service_area" sa
      WHERE sa."active" = true
        AND ${coversPoint(point)}
        AND EXISTS (
          SELECT 1 FROM "organization" o
          WHERE o."id" = sa."organization_id"
            AND o."status" = 'VERIFIED'
            AND o."organization_type" = ${organizationType}::"organization_type")
      ORDER BY sa."created_at" ASC, sa."id" ASC
      LIMIT ${boundedLimit}`);
    return rows.map(toRecord);
  }
}

function assertFinitePoint(point: GeoPoint): void {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) {
    throw new RangeError("Point coordinates must be finite numbers");
  }
}

/**
 * Containment predicate. RADIUS uses the same point expression as the expression GiST index.
 * Unqualified column names resolve to "service_area" in both callers.
 */
function coversPoint(point: GeoPoint): Prisma.Sql {
  const target = Prisma.sql`(public.ST_SetSRID(public.ST_MakePoint(${point.lng}::double precision, ${point.lat}::double precision), 4326)::public.geography)`;
  return Prisma.sql`(
    ("kind" = 'RADIUS' AND public.ST_DWithin(
      (public.ST_SetSRID(public.ST_MakePoint("center_lng", "center_lat"), 4326)::public.geography),
      ${target},
      "radius_meters"))
    OR ("kind" = 'POLYGON' AND public.ST_Covers("polygon", ${target})))`;
}
