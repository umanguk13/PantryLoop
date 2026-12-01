import {
  assertValidStorageKey,
  assertValidTtl,
  StorageObjectNotFoundError,
  type DocumentBucket,
  type DocumentStoragePort,
} from "./document-storage.ts";

interface StoredObject {
  readonly bytes: Buffer;
  readonly contentType: string;
}

/** Test double used by every automated test. Never touches the network. */
export class InMemoryDocumentStorage implements DocumentStoragePort {
  private readonly objects = new Map<string, StoredObject>();
  private urlCounter = 0;
  /** When set, every call rejects with this error (simulates an outage). */
  failWith: Error | undefined;

  private slot(bucket: DocumentBucket, key: string): string {
    assertValidStorageKey(key);
    return `${bucket}/${key}`;
  }

  private maybeFail(): void {
    if (this.failWith) throw this.failWith;
  }

  async upload(
    bucket: DocumentBucket,
    key: string,
    bytes: Buffer,
    contentType: string,
  ): Promise<void> {
    this.maybeFail();
    this.objects.set(this.slot(bucket, key), {
      bytes: Buffer.from(bytes),
      contentType,
    });
  }

  async createSignedUrl(
    bucket: DocumentBucket,
    key: string,
    ttlSeconds: number,
  ): Promise<string> {
    this.maybeFail();
    assertValidTtl(ttlSeconds);
    const slot = this.slot(bucket, key);
    if (!this.objects.has(slot)) throw new StorageObjectNotFoundError();
    this.urlCounter += 1;
    return `https://storage.invalid/signed/${slot}?token=test-${this.urlCounter}&expiresIn=${ttlSeconds}`;
  }

  async delete(bucket: DocumentBucket, key: string): Promise<void> {
    this.maybeFail();
    this.objects.delete(this.slot(bucket, key));
  }

  // Inspection helpers for tests.
  has(bucket: DocumentBucket, key: string): boolean {
    return this.objects.has(this.slot(bucket, key));
  }

  get(bucket: DocumentBucket, key: string): StoredObject | undefined {
    return this.objects.get(this.slot(bucket, key));
  }

  get size(): number {
    return this.objects.size;
  }

  keys(): string[] {
    return [...this.objects.keys()];
  }
}
