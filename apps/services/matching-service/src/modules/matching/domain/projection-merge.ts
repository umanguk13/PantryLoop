export interface VersionedProjection {
  readonly aggregateVersion: number;
}

/**
 * Pure (FR-003, FR-004). Returns `incoming` when nothing is stored or when its
 * `aggregateVersion` is strictly greater than the stored one. Otherwise returns
 * `stored` unchanged (same reference), so `result === incoming` tells a caller
 * that the event was applied.
 */
export function mergeIfNewer<T extends VersionedProjection>(
  stored: T | undefined,
  incoming: T,
): T {
  if (stored === undefined) return incoming;
  return incoming.aggregateVersion > stored.aggregateVersion
    ? incoming
    : stored;
}
