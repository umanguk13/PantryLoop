/**
 * Coordinate approximation (FR-041, OD-04 assumption: deterministic grid snapping).
 * Pure: no framework or ORM imports.
 *
 * The exact point is mapped to the center of the grid cell that contains it. Every point in a
 * cell yields the same output, so repeated writes reveal at most one approximation. Each cell is
 * at least `precisionMeters` tall and wide, so the result is never finer than the precision.
 */

export interface Coordinates {
  readonly latitude: number;
  readonly longitude: number;
}

export class InvalidLocationInputError extends Error {
  readonly code: "INVALID_PRECISION" | "INVALID_COORDINATES";

  constructor(code: "INVALID_PRECISION" | "INVALID_COORDINATES") {
    super(code);
    this.name = "InvalidLocationInputError";
    this.code = code;
  }
}

/** Meters per degree of latitude (and of longitude at the equator), WGS84 mean. */
const METERS_PER_DEGREE = 111_320;
const MAX_LONGITUDE_STEP_DEGREES = 360;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Snap exact coordinates to the center of a grid cell of at least `precisionMeters`.
 * Throws `InvalidLocationInputError` for a non-positive or non-finite precision (never clamps it)
 * and for coordinates outside the WGS84 range.
 */
export function approximateCoordinates(
  exact: Coordinates,
  precisionMeters: number,
): Coordinates {
  if (!isFiniteNumber(precisionMeters) || precisionMeters <= 0) {
    throw new InvalidLocationInputError("INVALID_PRECISION");
  }
  if (
    !isFiniteNumber(exact.latitude) ||
    !isFiniteNumber(exact.longitude) ||
    exact.latitude < -90 ||
    exact.latitude > 90 ||
    exact.longitude < -180 ||
    exact.longitude > 180
  ) {
    throw new InvalidLocationInputError("INVALID_COORDINATES");
  }

  const latStep = precisionMeters / METERS_PER_DEGREE;
  const latIndex = Math.floor(exact.latitude / latStep);
  const latLow = latIndex * latStep;
  const latHigh = latLow + latStep;

  // Use the latitude in the cell with the shortest east-west degree length (largest |lat|),
  // so the cell is at least `precisionMeters` wide everywhere inside it.
  const widestAbsLat = Math.min(
    90,
    Math.max(Math.abs(latLow), Math.abs(latHigh)),
  );
  const cosLat = Math.cos((widestAbsLat * Math.PI) / 180);
  const lonStep =
    cosLat <= 0
      ? MAX_LONGITUDE_STEP_DEGREES
      : Math.min(
          MAX_LONGITUDE_STEP_DEGREES,
          precisionMeters / (METERS_PER_DEGREE * cosLat),
        );
  const lonIndex = Math.floor(exact.longitude / lonStep);

  return {
    latitude: clamp(latLow + latStep / 2, -90, 90),
    longitude: clamp(lonIndex * lonStep + lonStep / 2, -180, 180),
  };
}
