/**
 * Deterministic coordinate approximation (FR-021, OD-10).
 *
 * Method: grid snapping. The exact point is mapped to the center of the grid cell that
 * contains it. Every cell is at least `precisionMeters` wide in both directions, so the
 * result never reveals more than one cell of resolution, and repeated calls with the same
 * input return the same output. Pure: no framework, ORM, clock or randomness.
 *
 * The precision has no default here. It comes from configuration, and the caller is
 * responsible for returning POLICY_NOT_CONFIGURED (FR-022) when it is absent.
 */

export interface Coordinates {
  readonly lat: number;
  readonly lng: number;
}

/** Meters per degree of latitude (and of longitude at the equator), spherical approximation. */
const METERS_PER_DEGREE = 111_320;

export class InvalidApproximationInputError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "InvalidApproximationInputError";
  }
}

function assertFiniteInRange(value: number, name: string, limit: number): void {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < -limit ||
    value > limit
  ) {
    throw new InvalidApproximationInputError(
      `${name} must be a finite number within [-${limit}, ${limit}]`,
    );
  }
}

/**
 * @throws InvalidApproximationInputError when precision is not a finite positive number
 *   (never clamped or defaulted) or when the coordinates are not finite and in range.
 */
export function approximateCoordinates(
  exact: Coordinates,
  precisionMeters: number,
): Coordinates {
  if (
    typeof precisionMeters !== "number" ||
    !Number.isFinite(precisionMeters) ||
    precisionMeters <= 0
  ) {
    throw new InvalidApproximationInputError(
      "precisionMeters must be a finite number greater than 0",
    );
  }
  assertFiniteInRange(exact.lat, "lat", 90);
  assertFiniteInRange(exact.lng, "lng", 180);

  // Latitude: cells of at least precisionMeters, anchored at -90.
  const latStep = precisionMeters / METERS_PER_DEGREE;
  const latIndex = Math.floor((exact.lat + 90) / latStep);
  const cellLatLow = -90 + latIndex * latStep;
  const cellLatHigh = cellLatLow + latStep;
  const lat = clamp((cellLatLow + cellLatHigh) / 2, -90, 90);

  // Longitude: width is chosen at the cell's edge nearest a pole (narrowest meters per degree),
  // so the cell is at least precisionMeters wide everywhere inside it. Derived from the cell,
  // not from the exact point, so all points in a cell share one result.
  const edgeLat = Math.min(
    90,
    Math.max(Math.abs(cellLatLow), Math.abs(cellLatHigh)),
  );
  const cosEdge = Math.cos((edgeLat * Math.PI) / 180);
  const lngStep =
    cosEdge <= 0
      ? 360
      : Math.min(360, precisionMeters / (METERS_PER_DEGREE * cosEdge));
  const lngIndex = Math.floor((exact.lng + 180) / lngStep);
  const lng = clamp(-180 + (lngIndex + 0.5) * lngStep, -180, 180);

  return { lat, lng };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
