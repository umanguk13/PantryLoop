/**
 * Port for private verification-document storage (DO-003, SEC-008, PRV-005).
 *
 * Objects live in a private bucket and are only reachable through short-lived
 * signed URLs. A signed URL is a bearer credential: callers and adapters must
 * never log it (NFR-004) and responses carrying one are `no-store` (SEC-012).
 * Adapter failures surface as `STORAGE_UNAVAILABLE` (FR-088, FS-023).
 */
export const VERIFICATION_DOCUMENTS_BUCKET = "verification-documents" as const;

export type DocumentBucket = typeof VERIFICATION_DOCUMENTS_BUCKET;

export interface DocumentStoragePort {
  upload(
    bucket: DocumentBucket,
    key: string,
    bytes: Buffer,
    contentType: string,
  ): Promise<void>;
  createSignedUrl(
    bucket: DocumentBucket,
    key: string,
    ttlSeconds: number,
  ): Promise<string>;
  /** Idempotent: deleting a missing object succeeds. */
  delete(bucket: DocumentBucket, key: string): Promise<void>;
}

/** Thrown by adapters when a signed URL is requested for a missing object. */
export class StorageObjectNotFoundError extends Error {
  constructor() {
    super("Storage object not found.");
    this.name = "StorageObjectNotFoundError";
  }
}

export function assertValidStorageKey(key: string): void {
  if (
    key.length === 0 ||
    key.startsWith("/") ||
    key.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error("Invalid storage key.");
  }
}

export function assertValidTtl(ttlSeconds: number): void {
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error("Signed URL TTL must be a positive integer.");
  }
}
