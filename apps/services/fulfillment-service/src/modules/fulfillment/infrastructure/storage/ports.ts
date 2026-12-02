export interface EvidenceStorage {
  put(input: {
    key: string;
    bytes: Buffer;
    contentType: string;
  }): Promise<void>;
  signedUrl(key: string, ttlSeconds: number): Promise<string>;
  remove(key: string): Promise<void>;
}
