// Validates: Requirements 32.5, 27.5, 16.5
// Electron fake for the shared Platform_Port contract. Secure storage goes through a fake IPC
// bridge that applies the real `desktop-contract` request and response schemas, as Desktop_Main does.
import { afterEach } from "vitest";
import { findIpcChannel } from "../desktop-contract/index.ts";
import {
  portOk,
  portUnavailable,
  type PortResult,
  type SecureStoragePort,
  type SecurityLevel,
} from "../ports.ts";
import { createWebPlatformAdapters } from "../web/index.ts";
import { runPlatformPortContract } from "./port-contract.ts";

afterEach(() => {
  localStorage.clear();
});

type Invoke = (channel: string, payload: unknown) => Promise<unknown>;

/** Fake Desktop_Main: validates request and response with the contract, stores in memory. */
function fakeBridge(safeStorageAvailable: boolean): Invoke {
  const store = new Map<string, string>();
  return async (channel, payload) => {
    const def = findIpcChannel(channel);
    if (def === undefined)
      throw new Error(`channel not allowlisted: ${channel}`);
    const req = def.request.parse(payload) as { key: string; value?: string };
    let result: unknown;
    if (channel === "secure-storage:write") {
      if (safeStorageAvailable) store.set(req.key, req.value ?? "");
      result = { stored: safeStorageAvailable };
    } else if (channel === "secure-storage:read") {
      result = {
        value: safeStorageAvailable ? (store.get(req.key) ?? null) : null,
      };
    } else {
      store.delete(req.key);
      result = {};
    }
    return def.response.parse(result);
  };
}

function electronSecureStorage(
  invoke: Invoke,
  level: SecurityLevel,
): SecureStoragePort {
  const unavailable = (): PortResult<never> =>
    portUnavailable("unsupported-platform");
  return {
    securityLevel: level,
    async get(key) {
      const r = (await invoke("secure-storage:read", { key })) as {
        value: string | null;
      };
      return level === "none" ? unavailable() : portOk(r.value);
    },
    async set(key, value) {
      const r = (await invoke("secure-storage:write", { key, value })) as {
        stored: boolean;
      };
      return r.stored ? portOk(true as const) : unavailable();
    },
    async remove(key) {
      await invoke("secure-storage:delete", { key });
      return portOk(true as const);
    },
  };
}

function createElectronFake(safeStorageAvailable: boolean) {
  const web = createWebPlatformAdapters();
  return {
    ...web,
    platformDetection: {
      detect: () => ({
        kind: "electron" as const,
        operatingSystem: "windows" as const,
      }),
    },
    secureStorage: electronSecureStorage(
      fakeBridge(safeStorageAvailable),
      safeStorageAvailable ? "os-keystore" : "none",
    ),
  };
}

runPlatformPortContract("electron fake (safeStorage available)", () =>
  createElectronFake(true),
);
runPlatformPortContract("electron fake (safeStorage unavailable)", () =>
  createElectronFake(false),
);
