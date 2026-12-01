/**
 * Port for donation image bytes held in the private Storage bucket.
 * DO-003, PRV-005: bytes are reachable only through Signed_URLs.
 * The caller supplies the TTL. This port never invents an expiry (FR-054).
 */
export interface ImageStoragePort {
  putObject(key: string, bytes: Buffer, contentType: string): Promise<void>;
  deleteObject(key: string): Promise<void>;
  getSignedUrl(key: string, ttlSeconds: number): Promise<string>;
}

/**
 * Raised by adapters when the storage backend cannot be reached or rejects the
 * call (FS-020). The message never carries a key, URL or credential. The
 * application layer maps it to the STORAGE_UNAVAILABLE envelope.
 */
export class StorageUnavailableError extends Error {
  constructor() {
    super("Image storage is unavailable.");
    this.name = "StorageUnavailableError";
  }
}

/** Shared argument check so every adapter rejects the same invalid input. */
export function assertValidTtlSeconds(ttlSeconds: number): void {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new RangeError("ttlSeconds must be a positive integer.");
  }
}

export function assertValidObjectKey(key: string): void {
  if (
    key.length === 0 ||
    key.startsWith("/") ||
    key.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new RangeError("Invalid object key.");
  }
}
