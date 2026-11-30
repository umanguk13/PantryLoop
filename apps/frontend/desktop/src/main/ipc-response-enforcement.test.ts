// Validates: Requirements 27.5, 16.5
import { IPC_CHANNELS } from "@pantryloop/frontend/core/platform/desktop-contract";
import { describe, expect, test } from "vitest";
import {
  createDesktopSession,
  type SafeStorageLike,
} from "./desktop-session.ts";
import {
  enforceIpcResponse,
  IPC_HANDLER_FAILED,
  IPC_INVALID_RESPONSE,
  registerIpcHandlers,
  type IpcHandlerResult,
  type IpcMainLike,
  type IpcSenderEvent,
} from "./ipc-validation.ts";
import {
  createSecureStorageIpcHandlers,
  type EncryptedKeyedStore,
} from "./secure-storage-handlers.ts";

const APP = "app://pantryloop";
const frame = { url: `${APP}/index.html` };
const event: IpcSenderEvent = {
  senderFrame: frame,
  sender: { mainFrame: frame },
};

function register(handlers: Parameters<typeof registerIpcHandlers>[1]) {
  const listeners = new Map<
    string,
    (e: IpcSenderEvent, p: unknown) => Promise<IpcHandlerResult>
  >();
  const ipc: IpcMainLike = { handle: (c, l) => void listeners.set(c, l) };
  registerIpcHandlers(ipc, handlers, APP, () => undefined);
  return async (
    channel: string,
    payload: unknown,
  ): Promise<IpcHandlerResult> => {
    const listener = listeners.get(channel);
    if (listener === undefined) throw new Error(`not registered: ${channel}`);
    return listener(event, payload);
  };
}

const LEAKS: Array<[string, unknown]> = [
  [
    "filesystem path",
    { value: "ok", path: "C:\\Users\\someone\\AppData\\session.bin" },
  ],
  [
    "environment variable",
    { value: "ok", env: { PANTRYLOOP_API_ORIGIN: "https://x" } },
  ],
  [
    "process information",
    { value: "ok", process: { pid: 1, platform: "win32", argv: ["a"] } },
  ],
];

describe("IPC response-schema enforcement", () => {
  test.each(LEAKS)(
    "a handler result carrying a %s is replaced by a stable code",
    async (_n, leak) => {
      const call = register({ "secure-storage:read": () => leak });
      const result = await call("secure-storage:read", { key: "prefs.theme" });
      expect(result).toEqual({ ok: false, code: IPC_INVALID_RESPONSE });
      expect(JSON.stringify(result)).not.toMatch(
        /AppData|PANTRYLOOP|pid|win32|argv/,
      );
    },
  );

  test("a result with the wrong shape is rejected and a conforming one is returned parsed", async () => {
    const bad = register({ "secure-storage:write": () => ({ stored: "yes" }) });
    expect(await bad("secure-storage:write", { key: "a", value: "b" })).toEqual(
      {
        ok: false,
        code: IPC_INVALID_RESPONSE,
      },
    );
    const good = register({ "secure-storage:write": () => ({ stored: true }) });
    expect(
      await good("secure-storage:write", { key: "a", value: "b" }),
    ).toEqual({
      ok: true,
      data: { stored: true },
    });
  });

  test("a refresh token in an auth response is rejected", async () => {
    const call = register({
      "auth:refresh": () => ({
        accessToken: "a",
        expiresAt: "2030-01-01T00:00:00.000Z",
        refreshToken: "secret-refresh",
      }),
    });
    const result = await call("auth:refresh", {});
    expect(result).toEqual({ ok: false, code: IPC_INVALID_RESPONSE });
    expect(JSON.stringify(result)).not.toContain("secret-refresh");
  });

  test("a thrown handler error never leaks its message", async () => {
    const call = register({
      "auth:logout": () => {
        throw new Error("ENOENT: C:\\secret\\path");
      },
    });
    expect(await call("auth:logout", {})).toEqual({
      ok: false,
      code: IPC_HANDLER_FAILED,
    });
  });

  test("every allowlisted response schema is strict: an extra field never passes", () => {
    const samples: Record<string, unknown> = {
      "auth:login": { accessToken: "a", expiresAt: "2030-01-01T00:00:00.000Z" },
      "auth:logout": {},
      "auth:refresh": {
        accessToken: "a",
        expiresAt: "2030-01-01T00:00:00.000Z",
      },
      "auth:get-token": { accessToken: null },
      "secure-storage:read": { value: null },
      "secure-storage:write": { stored: true },
      "secure-storage:delete": {},
    };
    for (const { channel } of IPC_CHANNELS) {
      const valid = samples[channel];
      expect(enforceIpcResponse(channel, valid).ok, channel).toBe(true);
      expect(
        enforceIpcResponse(channel, { ...(valid as object), cwd: "/home/x" })
          .ok,
        channel,
      ).toBe(false);
    }
  });

  test("an unknown channel fails closed", () => {
    expect(enforceIpcResponse("fs:read", {})).toEqual({
      ok: false,
      code: IPC_INVALID_RESPONSE,
    });
  });
});

function fakeSafeStorage(
  overrides: Partial<SafeStorageLike> = {},
): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${plain}`),
    decryptString: (blob) => blob.toString().replace(/^enc:/, ""),
    ...overrides,
  };
}

function keyedStore(): EncryptedKeyedStore & { blobs: Map<string, Buffer> } {
  const blobs = new Map<string, Buffer>();
  return {
    blobs,
    read: async (k) => blobs.get(k),
    write: async (k, b) => void blobs.set(k, b),
    remove: async (k) => void blobs.delete(k),
  };
}

describe("secure-storage handlers and the safeStorage-unavailable fallback", () => {
  test("available: values are stored encrypted and round-trip through the gate", async () => {
    const store = keyedStore();
    const call = register(
      createSecureStorageIpcHandlers(fakeSafeStorage(), store),
    );
    expect(
      await call("secure-storage:write", { key: "k1", value: "v" }),
    ).toEqual({
      ok: true,
      data: { stored: true },
    });
    expect(store.blobs.get("k1")?.toString()).toBe("enc:v");
    expect(await call("secure-storage:read", { key: "k1" })).toEqual({
      ok: true,
      data: { value: "v" },
    });
    expect(await call("secure-storage:delete", { key: "k1" })).toEqual({
      ok: true,
      data: {},
    });
    expect(await call("secure-storage:read", { key: "k1" })).toEqual({
      ok: true,
      data: { value: null },
    });
  });

  test.each([
    ["unavailable", { isEncryptionAvailable: () => false }],
    ["plaintext backend", { getSelectedStorageBackend: () => "basic_text" }],
    [
      "probe throws",
      {
        isEncryptionAvailable: () => {
          throw new Error("x");
        },
      },
    ],
  ] as Array<[string, Partial<SafeStorageLike>]>)(
    "%s: nothing is persisted and nothing is read",
    async (_n, overrides) => {
      const store = keyedStore();
      store.blobs.set("k1", Buffer.from("enc:stale"));
      const call = register(
        createSecureStorageIpcHandlers(fakeSafeStorage(overrides), store),
      );
      expect(
        await call("secure-storage:write", { key: "k2", value: "v" }),
      ).toEqual({
        ok: true,
        data: { stored: false },
      });
      expect(store.blobs.has("k2")).toBe(false);
      expect(await call("secure-storage:read", { key: "k1" })).toEqual({
        ok: true,
        data: { value: null },
      });
    },
  );

  test("the renderer cannot read, write or delete a refresh-token key", async () => {
    const store = keyedStore();
    store.blobs.set("session.refresh-token", Buffer.from("enc:r"));
    const call = register(
      createSecureStorageIpcHandlers(fakeSafeStorage(), store),
    );
    for (const [channel, payload] of [
      ["secure-storage:read", { key: "session.refresh-token" }],
      ["secure-storage:write", { key: "refresh", value: "x" }],
      ["secure-storage:delete", { key: "refreshToken" }],
    ] as const) {
      expect(await call(channel, payload)).toEqual({
        ok: false,
        code: "IPC_INVALID_PAYLOAD",
      });
    }
    expect(store.blobs.get("session.refresh-token")?.toString()).toBe("enc:r");
  });

  test("handlers re-check the key themselves (defense in depth)", async () => {
    const handlers = createSecureStorageIpcHandlers(
      fakeSafeStorage(),
      keyedStore(),
    );
    await expect(
      handlers["secure-storage:read"]?.({ key: "../etc/passwd" }),
    ).rejects.toThrow();
    await expect(
      handlers["secure-storage:write"]?.({ key: "my-refresh", value: "x" }),
    ).rejects.toThrow();
  });

  test("memory-only desktop session reports memoryOnly and never touches the store", async () => {
    const writes: Buffer[] = [];
    const session = createDesktopSession({
      gatewayOrigin: "https://gw.test",
      fetch: async () => ({
        status: 200,
        json: async () => ({
          accessToken: "a",
          expiresAt: "2030-01-01T00:00:00.000Z",
          refreshToken: "r",
        }),
      }),
      safeStorage: fakeSafeStorage({ isEncryptionAvailable: () => false }),
      store: {
        read: async () => undefined,
        write: async (b) => void writes.push(b),
        remove: async () => undefined,
      },
    });
    await session.login({ email: "a@b.c", password: "pw" });
    expect(session.securityLevel()).toBe("memoryOnly");
    expect(writes).toHaveLength(0);
  });
});
