import type { EvidenceStorage } from "./ports.ts";
import { upstreamUnavailable } from "../../presentation/errors.ts";

export class InMemoryEvidenceStorage implements EvidenceStorage {
  readonly objects = new Map<string, { bytes: Buffer; contentType: string }>();

  async put(input: {
    key: string;
    bytes: Buffer;
    contentType: string;
  }): Promise<void> {
    if (this.objects.has(input.key)) throw upstreamUnavailable();
    this.objects.set(input.key, {
      bytes: Buffer.from(input.bytes),
      contentType: input.contentType,
    });
  }
  async signedUrl(key: string, ttlSeconds: number): Promise<string> {
    if (
      !this.objects.has(key) ||
      !Number.isSafeInteger(ttlSeconds) ||
      ttlSeconds <= 0
    )
      throw upstreamUnavailable();
    return `https://evidence.invalid/signed/${encodeURIComponent(key)}?ttl=${ttlSeconds}`;
  }
  async remove(key: string): Promise<void> {
    this.objects.delete(key);
  }
}
