import {
  assertValidObjectKey,
  assertValidTtlSeconds,
  StorageUnavailableError,
  type ImageStoragePort,
} from "./image-storage.ts";

export interface HttpSupabaseStorageOptions {
  /** Project URL, for example https://<ref>.supabase.co. */
  readonly supabaseUrl: string;
  /** Existing private bucket. This adapter never creates one. */
  readonly bucket: string;
  /** Server-side service-role key. SEC-007: never log, return or embed it. */
  readonly serviceRoleKey: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 5000;

/**
 * Supabase Storage adapter over the REST API. Shell only: exercised by a
 * separately gated suite that is off by default. The service-role key is used
 * for Storage calls only and is read from the environment, never from a client.
 */
export class HttpSupabaseStorage implements ImageStoragePort {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  private readonly options: HttpSupabaseStorageOptions;

  constructor(options: HttpSupabaseStorageOptions) {
    this.options = options;
    this.base = options.supabaseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Builds the adapter from environment variables. Returns undefined when any is unset. */
  static fromEnvironment(
    env: NodeJS.ProcessEnv = process.env,
  ): HttpSupabaseStorage | undefined {
    const supabaseUrl = env["SUPABASE_URL"];
    const serviceRoleKey = env["SUPABASE_SERVICE_ROLE_KEY"];
    const bucket = env["STORAGE_BUCKET_DONATION_IMAGES"];
    if (!supabaseUrl || !serviceRoleKey || !bucket) {
      return undefined;
    }
    return new HttpSupabaseStorage({ supabaseUrl, serviceRoleKey, bucket });
  }

  async putObject(
    key: string,
    bytes: Buffer,
    contentType: string,
  ): Promise<void> {
    assertValidObjectKey(key);
    const response = await this.request(this.objectPath("object", key), {
      method: "POST",
      headers: { "content-type": contentType, "x-upsert": "false" },
      body: new Uint8Array(bytes),
    });
    if (!response.ok) {
      throw new StorageUnavailableError();
    }
  }

  async deleteObject(key: string): Promise<void> {
    assertValidObjectKey(key);
    const response = await this.request(this.objectPath("object", key), {
      method: "DELETE",
    });
    // Deleting an object that is already gone is not a failure.
    if (!response.ok && response.status !== 404) {
      throw new StorageUnavailableError();
    }
  }

  async getSignedUrl(key: string, ttlSeconds: number): Promise<string> {
    assertValidObjectKey(key);
    assertValidTtlSeconds(ttlSeconds);
    const response = await this.request(this.objectPath("object/sign", key), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expiresIn: ttlSeconds }),
    });
    if (!response.ok) {
      throw new StorageUnavailableError();
    }
    const body = (await response.json().catch(() => undefined)) as
      { signedURL?: unknown } | undefined;
    const signed = body?.signedURL;
    if (typeof signed !== "string" || signed.length === 0) {
      throw new StorageUnavailableError();
    }
    return `${this.base}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
  }

  private objectPath(prefix: string, key: string): string {
    const encodedKey = key.split("/").map(encodeURIComponent).join("/");
    return `/storage/v1/${prefix}/${encodeURIComponent(this.options.bucket)}/${encodedKey}`;
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(`${this.base}${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          authorization: `Bearer ${this.options.serviceRoleKey}`,
          apikey: this.options.serviceRoleKey,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Drop the cause: it can embed the request URL or headers.
      throw new StorageUnavailableError();
    }
  }
}
