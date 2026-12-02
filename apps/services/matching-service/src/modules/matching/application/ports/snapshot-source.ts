/**
 * Paged read of the owning service's bulk snapshots (FR-007). The rebuild use case depends on this port only.
 * The implementations are the HTTP clients in `infrastructure/snapshot-clients`.
 */
export interface SnapshotPage<T> {
  /** Projection rows built from the snapshots of this page. Snapshots that cannot be projected are left out. */
  readonly items: readonly T[];
  /** Snapshots of this page that were left out (wrong organization type, missing location or quantity). */
  readonly skipped: number;
  /** Opaque cursor of the next page, or null on the last page. */
  readonly nextCursor: string | null;
}

export interface SnapshotSource<T> {
  /** `cursor` is null for the first page. Throws when the owning service cannot be reached or answers badly. */
  fetchPage(cursor: string | null, limit: number): Promise<SnapshotPage<T>>;
}

/** The owning service did not return a usable page. The rebuild stops at its last committed cursor. */
export class SnapshotSourceError extends Error {
  readonly code: "SNAPSHOT_SOURCE_UNAVAILABLE" | "SNAPSHOT_SOURCE_INVALID";
  constructor(
    code: "SNAPSHOT_SOURCE_UNAVAILABLE" | "SNAPSHOT_SOURCE_INVALID",
    message: string,
  ) {
    super(message);
    this.name = "SnapshotSourceError";
    this.code = code;
  }
}
