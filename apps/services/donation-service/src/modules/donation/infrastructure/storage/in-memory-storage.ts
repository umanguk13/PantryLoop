import {
  assertValidObjectKey,
  assertValidTtlSeconds,
  StorageUnavailableError,
  type ImageStoragePort,
} from "./image-storage.ts";

interface StoredObject {
  readonly bytes: Buffer;
  readonly contentType: string;
}

/**
 * Test double used by every automated test. Holds bytes in memory and issues
 * fake signed URLs. Not a production adapter.
 */
export class InMemoryImageStorage implements ImageStoragePort {
  private readonly objects = new Map<string, StoredObject>();
  private failing = false;

  /** Simulates a Storage outage (FS-020). */
  setUnavailable(unavailable: boolean): void {
    this.failing = unavailable;
  }

  async putObject(
    key: string,
    bytes: Buffer,
    contentType: string,
  ): Promise<void> {
    this.guard();
    assertValidObjectKey(key);
    this.objects.set(key, { bytes: Buffer.from(bytes), contentType });
  }

  async deleteObject(key: string): Promise<void> {
    this.guard();
    assertValidObjectKey(key);
    this.objects.delete(key);
  }

  async getSignedUrl(key: string, ttlSeconds: number): Promise<string> {
    this.guard();
    assertValidObjectKey(key);
    assertValidTtlSeconds(ttlSeconds);
    if (!this.objects.has(key)) {
      throw new StorageUnavailableError();
    }
    return `memory://donation-images/${key}?ttl=${ttlSeconds}&token=test-signature`;
  }

  has(key: string): boolean {
    return this.objects.has(key);
  }

  read(key: string): { bytes: Buffer; contentType: string } | undefined {
    const stored = this.objects.get(key);
    return stored
      ? { bytes: Buffer.from(stored.bytes), contentType: stored.contentType }
      : undefined;
  }

  get size(): number {
    return this.objects.size;
  }

  private guard(): void {
    if (this.failing) {
      throw new StorageUnavailableError();
    }
  }
}
