// Geographic bucketing (task 2.10, FR-031). Uses only already-public location data
// published by Donation events; this service never receives or stores an exact
// address or exact coordinate (security.md). Pure, no I/O.

export interface PublicLocation {
  readonly localityLabel?: string;
  readonly approxGridCell?: string;
}

/** The locality label when present, else the grid cell, else "UNKNOWN". */
export function bucketByGeography(publicLocation: PublicLocation): string {
  const locality = publicLocation.localityLabel?.trim();
  if (locality !== undefined && locality !== "") return locality;
  const grid = publicLocation.approxGridCell?.trim();
  if (grid !== undefined && grid !== "") return grid;
  return "UNKNOWN";
}
