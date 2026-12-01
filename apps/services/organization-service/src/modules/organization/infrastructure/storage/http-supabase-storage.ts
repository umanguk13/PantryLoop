import { storageUnavailable } from "../../presentation/errors.ts";
import {
  assertValidStorageKey,
  assertValidTtl,
  StorageObjectNotFoundError,
  type DocumentBucket,
  type DocumentStoragePort,
} from "./document-storage.ts";

export interface HttpSupabaseStorageOptions {
  /** Project URL, e.g. https://<ref>.supabase.co */
  readonly supabaseUrl: string;
  /** Server-side service-role key. Never sent to a client, never logged. */
  readonly serviceRoleKey: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Supabase Storage adapter over the REST API using Node's fetch. It does not
 * create buckets. Error messages never include URLs, keys or response bodies,
 * so signed URLs and credentials cannot leak into logs.
 */
export class HttpSupabaseStorage implements DocumentStoragePort {
  private readonly base: string;
  private readonly key: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpSupabaseStorageOptions) {
    this.base = options.supabaseUrl.replace(/\/+$/, "");
    this.key = options.serviceRoleKey;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** Builds the adapter from environment only; undefined when not configured. */
  static fromEnv(
    env: NodeJS.ProcessEnv = process.env,
  ): HttpSupabaseStorage | undefined {
    const supabaseUrl = env["SUPABASE_URL"];
    const serviceRoleKey = env["SUPABASE_SERVICE_ROLE_KEY"];
    if (!supabaseUrl || !serviceRoleKey) return undefined;
    return new HttpSupabaseStorage({ supabaseUrl, serviceRoleKey });
  }

  private objectPath(bucket: DocumentBucket, key: string): string {
    assertValidStorageKey(key);
    return `${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
  }

  private async call(
    path: string,
    init: {
      method: string;
      headers?: Record<string, string>;
      body?: string | Uint8Array;
    },
  ): Promise<Response> {
    try {
      return await this.fetchImpl(`${this.base}/storage/v1/${path}`, {
        method: init.method,
        ...(init.body === undefined ? {} : { body: init.body }),
        headers: {
          apikey: this.key,
          authorization: `Bearer ${this.key}`,
          ...init.headers,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw storageUnavailable();
    }
  }

  async upload(
    bucket: DocumentBucket,
    key: string,
    bytes: Buffer,
    contentType: string,
  ): Promise<void> {
    const res = await this.call(`object/${this.objectPath(bucket, key)}`, {
      method: "POST",
      headers: { "content-type": contentType, "x-upsert": "false" },
      body: new Uint8Array(bytes),
    });
    if (!res.ok) throw storageUnavailable();
  }

  async createSignedUrl(
    bucket: DocumentBucket,
    key: string,
    ttlSeconds: number,
  ): Promise<string> {
    assertValidTtl(ttlSeconds);
    const res = await this.call(`object/sign/${this.objectPath(bucket, key)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expiresIn: ttlSeconds }),
    });
    if (res.status === 400 || res.status === 404) {
      throw new StorageObjectNotFoundError();
    }
    if (!res.ok) throw storageUnavailable();
    let signed: unknown;
    try {
      signed = ((await res.json()) as { signedURL?: unknown }).signedURL;
    } catch {
      throw storageUnavailable();
    }
    if (typeof signed !== "string" || signed.length === 0) {
      throw storageUnavailable();
    }
    if (/^https?:\/\//i.test(signed)) return signed;
    return `${this.base}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
  }

  async delete(bucket: DocumentBucket, key: string): Promise<void> {
    const res = await this.call(`object/${this.objectPath(bucket, key)}`, {
      method: "DELETE",
    });
    if (res.status === 404) return;
    if (!res.ok) throw storageUnavailable();
  }
}
