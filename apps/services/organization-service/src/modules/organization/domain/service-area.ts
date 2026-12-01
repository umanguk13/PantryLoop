/**
 * Service_Area geometry validation (FR-032, FR-033).
 *
 * A Service_Area is either a radius around a center point or a polygon boundary.
 * Limits (maximum radius, maximum vertex count, maximum areas per Organization) are policy
 * values (OD-08). They are passed in as arguments: this module holds no policy value and no
 * default. The caller returns POLICY_NOT_CONFIGURED (FR-033) when a limit is unset, before
 * calling in here.
 *
 * Validation never throws for bad geometry; it returns a result the caller maps to
 * VALIDATION_FAILED. Pure: no framework or ORM imports.
 *
 * Polygon rules: vertices are [lng, lat] positions in degrees, treated as planar. A closing
 * vertex equal to the first is accepted and not counted. At least 3 distinct vertices, no
 * repeated vertex, non-zero area, and no two non-adjacent edges may touch or cross.
 */

export interface GeoPoint {
  readonly lat: number;
  readonly lng: number;
}

export interface RadiusServiceArea {
  readonly kind: "RADIUS";
  readonly center: GeoPoint;
  readonly radiusMeters: number;
}

export interface PolygonServiceArea {
  readonly kind: "POLYGON";
  readonly vertices: readonly GeoPoint[];
}

export type ServiceAreaGeometry = RadiusServiceArea | PolygonServiceArea;

export interface ServiceAreaLimits {
  readonly maxRadiusMeters: number;
  readonly maxVertices: number;
  readonly maxAreasPerOrganization: number;
}

export type ServiceAreaViolation =
  | "INVALID_LIMITS"
  | "UNKNOWN_KIND"
  | "INVALID_CENTER"
  | "INVALID_RADIUS"
  | "RADIUS_EXCEEDS_LIMIT"
  | "INVALID_VERTEX"
  | "TOO_FEW_VERTICES"
  | "TOO_MANY_VERTICES"
  | "DUPLICATE_VERTEX"
  | "ZERO_AREA"
  | "SELF_INTERSECTING"
  | "AREA_COUNT_EXCEEDS_LIMIT";

export type ServiceAreaValidation =
  | { readonly valid: true }
  | { readonly valid: false; readonly violation: ServiceAreaViolation };

const OK: ServiceAreaValidation = Object.freeze({ valid: true });

function fail(violation: ServiceAreaViolation): ServiceAreaValidation {
  return { valid: false, violation };
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isValidPoint(p: unknown): p is GeoPoint {
  if (typeof p !== "object" || p === null) return false;
  const { lat, lng } = p as { lat?: unknown; lng?: unknown };
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function samePoint(a: GeoPoint, b: GeoPoint): boolean {
  return a.lat === b.lat && a.lng === b.lng;
}

/** Cross product of (b - a) x (c - a), with x = lng and y = lat. */
function orient(a: GeoPoint, b: GeoPoint, c: GeoPoint): number {
  return (b.lng - a.lng) * (c.lat - a.lat) - (b.lat - a.lat) * (c.lng - a.lng);
}

function onSegment(a: GeoPoint, b: GeoPoint, p: GeoPoint): boolean {
  return (
    Math.min(a.lng, b.lng) <= p.lng &&
    p.lng <= Math.max(a.lng, b.lng) &&
    Math.min(a.lat, b.lat) <= p.lat &&
    p.lat <= Math.max(a.lat, b.lat)
  );
}

/** True when closed segments ab and cd share at least one point (crossing or touching). */
function segmentsIntersect(
  a: GeoPoint,
  b: GeoPoint,
  c: GeoPoint,
  d: GeoPoint,
): boolean {
  const o1 = Math.sign(orient(a, b, c));
  const o2 = Math.sign(orient(a, b, d));
  const o3 = Math.sign(orient(c, d, a));
  const o4 = Math.sign(orient(c, d, b));
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(a, b, c)) return true;
  if (o2 === 0 && onSegment(a, b, d)) return true;
  if (o3 === 0 && onSegment(c, d, a)) return true;
  if (o4 === 0 && onSegment(c, d, b)) return true;
  return false;
}

/** Removes an explicit closing vertex (last equal to first). */
function openRing(vertices: readonly GeoPoint[]): readonly GeoPoint[] {
  const first = vertices[0];
  const last = vertices[vertices.length - 1];
  if (
    vertices.length > 1 &&
    first !== undefined &&
    last !== undefined &&
    samePoint(first, last)
  ) {
    return vertices.slice(0, -1);
  }
  return vertices;
}

/** Twice the signed planar area of the ring (shoelace). */
function doubleArea(ring: readonly GeoPoint[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i] as GeoPoint;
    const q = ring[(i + 1) % ring.length] as GeoPoint;
    sum += p.lng * q.lat - q.lng * p.lat;
  }
  return sum;
}

/** True when any two edges of the closed ring that are not adjacent share a point. */
export function isSelfIntersecting(vertices: readonly GeoPoint[]): boolean {
  const ring = openRing(vertices);
  const n = ring.length;
  if (n < 4) {
    // A triangle's edges are all adjacent; it can only degenerate (collinear), handled as zero area.
    return false;
  }
  for (let i = 0; i < n; i += 1) {
    const a = ring[i] as GeoPoint;
    const b = ring[(i + 1) % n] as GeoPoint;
    for (let j = i + 1; j < n; j += 1) {
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) continue;
      const c = ring[j] as GeoPoint;
      const d = ring[(j + 1) % n] as GeoPoint;
      if (segmentsIntersect(a, b, c, d)) return true;
    }
  }
  return false;
}

function validateLimits(limits: ServiceAreaLimits): boolean {
  return (
    isPositiveFinite(limits.maxRadiusMeters) &&
    Number.isInteger(limits.maxVertices) &&
    limits.maxVertices >= 3 &&
    Number.isInteger(limits.maxAreasPerOrganization) &&
    limits.maxAreasPerOrganization >= 1
  );
}

/** FR-032: validates one geometry against the supplied limits. */
export function validateServiceArea(
  geometry: ServiceAreaGeometry,
  limits: ServiceAreaLimits,
): ServiceAreaValidation {
  if (!validateLimits(limits)) return fail("INVALID_LIMITS");

  const candidate = geometry as { kind?: unknown };
  if (candidate.kind === "RADIUS") {
    const radius = geometry as RadiusServiceArea;
    if (!isValidPoint(radius.center)) return fail("INVALID_CENTER");
    if (!isPositiveFinite(radius.radiusMeters)) return fail("INVALID_RADIUS");
    if (radius.radiusMeters > limits.maxRadiusMeters)
      return fail("RADIUS_EXCEEDS_LIMIT");
    return OK;
  }

  if (candidate.kind === "POLYGON") {
    const polygon = geometry as PolygonServiceArea;
    if (
      !Array.isArray(polygon.vertices) ||
      !polygon.vertices.every(isValidPoint)
    )
      return fail("INVALID_VERTEX");
    const ring = openRing(polygon.vertices);
    if (ring.length < 3) return fail("TOO_FEW_VERTICES");
    if (ring.length > limits.maxVertices) return fail("TOO_MANY_VERTICES");
    const seen = new Set<string>();
    for (const p of ring) {
      const key = `${p.lat},${p.lng}`;
      if (seen.has(key)) return fail("DUPLICATE_VERTEX");
      seen.add(key);
    }
    if (doubleArea(ring) === 0) return fail("ZERO_AREA");
    if (isSelfIntersecting(ring)) return fail("SELF_INTERSECTING");
    return OK;
  }

  return fail("UNKNOWN_KIND");
}

/**
 * FR-033: checks the per-Organization count after adding one more area.
 * `currentActiveCount` is the number of active areas before the addition.
 */
export function validateServiceAreaCount(
  currentActiveCount: number,
  limits: ServiceAreaLimits,
): ServiceAreaValidation {
  if (!validateLimits(limits)) return fail("INVALID_LIMITS");
  if (!Number.isInteger(currentActiveCount) || currentActiveCount < 0)
    return fail("AREA_COUNT_EXCEEDS_LIMIT");
  return currentActiveCount + 1 > limits.maxAreasPerOrganization
    ? fail("AREA_COUNT_EXCEEDS_LIMIT")
    : OK;
}
