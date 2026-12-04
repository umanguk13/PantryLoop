// secure-storage:* IPC handlers for Desktop_Main (PL-001 Requirements 16.5, 27.5, 27.7).
// Pure and free of any `electron` import: `safeStorage` and the blob store are injected.
//
// - Values are encrypted with `safeStorage` before they reach the store; the store sees ciphertext only.
// - When `safeStorage` is unavailable or on a plaintext backend, nothing is persisted and nothing
//   is read: read returns null, write returns `stored: false`, delete succeeds.
// - Keys are validated by the channel request schema, which refuses refresh-token keys, so the
//   renderer can neither read nor write one. Keys are re-checked here as defense in depth.
import { secureStorageKeySchema } from "@pantryloop/frontend/core/platform/desktop-contract";
import { canPersistSecurely, type SafeStorageLike } from "./desktop-session.ts";
import type { IpcHandler } from "./ipc-validation.ts";

/** Keyed ciphertext store. Only ciphertext is ever passed to it. */
export interface EncryptedKeyedStore {
  read(key: string): Promise<Buffer | undefined>;
  write(key: string, blob: Buffer): Promise<void>;
  remove(key: string): Promise<void>;
}

const keyOf = (data: unknown): string => {
  const key = (data as { key?: unknown } | null)?.key;
  return secureStorageKeySchema.parse(key);
};

export function createSecureStorageIpcHandlers(
  safeStorage: SafeStorageLike,
  store: EncryptedKeyedStore,
): Record<string, IpcHandler> {
  return {
    "secure-storage:read": async (data) => {
      const key = keyOf(data);
      if (!canPersistSecurely(safeStorage)) return { value: null };
      try {
        const blob = await store.read(key);
        return {
          value: blob === undefined ? null : safeStorage.decryptString(blob),
        };
      } catch {
        return { value: null };
      }
    },
    "secure-storage:write": async (data) => {
      const key = keyOf(data);
      const value = (data as { value: string }).value;
      if (!canPersistSecurely(safeStorage)) return { stored: false };
      try {
        await store.write(key, safeStorage.encryptString(value));
        return { stored: true };
      } catch {
        return { stored: false };
      }
    },
    "secure-storage:delete": async (data) => {
      const key = keyOf(data);
      try {
        await store.remove(key);
      } catch {
        // Best effort; the renderer only needs to know the value is no longer readable.
      }
      return {};
    },
  };
}
