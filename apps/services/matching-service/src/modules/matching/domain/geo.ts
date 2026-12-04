import type { GeoPoint } from "./snapshot-types.ts";

const EARTH_RADIUS_METERS = 6_371_008.8;
const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;

/**
 * Great-circle distance on a sphere. The marketplace SQL filter uses PostGIS
 * geography (spheroid), so results can differ from it by a fraction of a percent.
 * Eligibility uses this function only. Pure.
 */
export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.lat)) *
      Math.cos(toRadians(b.lat)) *
      Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Even-odd ray casting on the lat/lng plane. Adequate for service areas that do
 * not cross the antimeridian or a pole. Boundary points may fall on either side.
 */
export function pointInPolygon(
  point: GeoPoint,
  vertices: readonly GeoPoint[],
): boolean {
  if (vertices.length < 3) return false;
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const a = vertices[i] as GeoPoint;
    const b = vertices[j] as GeoPoint;
    const crosses =
      a.lat > point.lat !== b.lat > point.lat &&
      point.lng <
        ((b.lng - a.lng) * (point.lat - a.lat)) / (b.lat - a.lat) + a.lng;
    if (crosses) inside = !inside;
  }
  return inside;
}

/** Arithmetic mean of the vertices. Pure. */
export function vertexCentroid(vertices: readonly GeoPoint[]): GeoPoint {
  let lat = 0;
  let lng = 0;
  for (const vertex of vertices) {
    lat += vertex.lat;
    lng += vertex.lng;
  }
  const n = Math.max(1, vertices.length);
  return { lat: lat / n, lng: lng / n };
}
