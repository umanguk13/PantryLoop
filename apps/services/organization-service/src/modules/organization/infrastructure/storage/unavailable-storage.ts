import { storageUnavailable } from "../../presentation/errors.ts";
import type { DocumentStoragePort } from "./document-storage.ts";

/**
 * Storage port used when Supabase Storage is not configured. Every operation fails closed with
 * `STORAGE_UNAVAILABLE` (FR-088), so the rest of the service keeps working without it.
 */
export class UnavailableDocumentStorage implements DocumentStoragePort {
  public upload(): Promise<void> {
    return Promise.reject(storageUnavailable());
  }

  public createSignedUrl(): Promise<string> {
    return Promise.reject(storageUnavailable());
  }

  public delete(): Promise<void> {
    return Promise.reject(storageUnavailable());
  }
}
