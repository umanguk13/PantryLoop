import { z } from "zod";
import type { ServiceConfig } from "../../../../config/config.ts";
import { upstreamUnavailable } from "../../presentation/errors.ts";
import type { EvidenceStorage } from "./ports.ts";

const keyPattern = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
const bucketSchema = z.object({ id: z.string(), public: z.literal(false) });
const signedSchema = z.object({ signedURL: z.string().min(1) });

export function createEvidenceStorage(config: ServiceConfig): EvidenceStorage {
  const {
    SUPABASE_URL: url,
    SUPABASE_SERVICE_ROLE_KEY: secret,
    STORAGE_BUCKET_FULFILLMENT_EVIDENCE: bucket,
  } = config;
  const base = url?.replace(/\/+$/, "");
  async function request(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    if (!base || !secret || !bucket) throw upstreamUnavailable();
    try {
      return await fetch(`${base}/storage/v1${path}`, {
        ...init,
        headers: {
          ...init.headers,
          apikey: secret,
          authorization: `Bearer ${secret}`,
        },
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
    } catch {
      throw upstreamUnavailable();
    }
  }
  async function privateBucket(): Promise<void> {
    try {
      const response = await request(
        `/bucket/${encodeURIComponent(bucket ?? "")}`,
      );
      if (!response.ok) throw new Error();
      const value = bucketSchema.parse(await response.json());
      if (value.id !== bucket) throw new Error();
    } catch {
      throw upstreamUnavailable();
    }
  }
  function objectPath(key: string): string {
    if (!keyPattern.test(key) || key.length > 512 || !bucket)
      throw upstreamUnavailable();
    return `/${encodeURIComponent(bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`;
  }
  return {
    async put(input) {
      const path = objectPath(input.key);
      await privateBucket();
      const response = await request(`/object${path}`, {
        method: "POST",
        headers: { "content-type": input.contentType, "x-upsert": "false" },
        body: new Uint8Array(input.bytes),
      });
      if (!response.ok) throw upstreamUnavailable();
    },
    async signedUrl(key, ttlSeconds) {
      const path = objectPath(key);
      if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0)
        throw upstreamUnavailable();
      await privateBucket();
      try {
        const response = await request(`/object/sign${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expiresIn: ttlSeconds }),
        });
        if (!response.ok || !base) throw new Error();
        const signed = signedSchema.parse(await response.json()).signedURL;
        const expected = `/object/sign${path}?`;
        if (!signed.startsWith(expected)) throw new Error();
        return `${base}/storage/v1${signed}`;
      } catch {
        throw upstreamUnavailable();
      }
    },
    async remove(key) {
      const path = objectPath(key);
      await privateBucket();
      const response = await request(`/object${path}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw upstreamUnavailable();
    },
  };
}
