import { describe, expect, test } from "vitest";
import {
  canPersistSecurely,
  createAuthIpcHandlers,
  createDesktopSession,
  SessionError,
  type EncryptedBlobStore,
  type FetchLike,
  type SafeStorageLike,
} from "./desktop-session.ts";
import { IpcHandlerError } from "./ipc-validation.ts";

const EXPIRES = "2030-01-01T00:00:00.000Z";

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

function fakeStore(): EncryptedBlobStore & { blob: Buffer | undefined } {
  const store = {
    blob: undefined as Buffer | undefined,
    read: async () => store.blob,
    write: async (b: Buffer) => {
      store.blob = b;
    },
    remove: async () => {
      store.blob = undefined;
    },
  };
  return store;
}

interface Call {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(
  replies: Array<{ status: number; body?: unknown } | "network-error">,
): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const queue = [...replies];
  const fetch: FetchLike = async (url, init) => {
    calls.push({
      url,
      headers: init.headers,
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    });
    const next = queue.shift();
    if (next === undefined || next === "network-error")
      throw new Error("offline");
    return { status: next.status, json: async () => next.body };
  };
  return { fetch, calls };
}

const tokens = (n: number) => ({
  status: 200,
  body: {
    accessToken: `access-${n}`,
    expiresAt: EXPIRES,
    refreshToken: `refresh-${n}`,
  },
});

function setup(
  replies: Parameters<typeof fakeFetch>[0],
  safeStorage: SafeStorageLike = fakeSafeStorage(),
) {
  const store = fakeStore();
  const { fetch, calls } = fakeFetch(replies);
  const session = createDesktopSession({
    gatewayOrigin: "https://gw.test",
    fetch,
    safeStorage,
    store,
  });
  return { session, store, calls };
}

const credentials = { email: "a@b.c", password: "pw" };

describe("canPersistSecurely", () => {
  test("false when unavailable, on a plaintext backend or when the probe throws", () => {
    expect(canPersistSecurely(fakeSafeStorage())).toBe(true);
    expect(
      canPersistSecurely(
        fakeSafeStorage({ isEncryptionAvailable: () => false }),
      ),
    ).toBe(false);
    expect(
      canPersistSecurely(
        fakeSafeStorage({ getSelectedStorageBackend: () => "basic_text" }),
      ),
    ).toBe(false);
    expect(
      canPersistSecurely(
        fakeSafeStorage({ getSelectedStorageBackend: () => "gnome_libsecret" }),
      ),
    ).toBe(true);
    expect(
      canPersistSecurely(
        fakeSafeStorage({
          isEncryptionAvailable: () => {
            throw new Error("x");
          },
        }),
      ),
    ).toBe(false);
  });
});

describe("desktop session", () => {
  test("login calls the Gateway from main, returns only the access grant and stores the refresh token encrypted", async () => {
    const { session, store, calls } = setup([tokens(1)]);
    const grant = await session.login(credentials);
    expect(grant).toEqual({ accessToken: "access-1", expiresAt: EXPIRES });
    expect(JSON.stringify(grant)).not.toContain("refresh");
    expect(calls[0]?.url).toBe("https://gw.test/api/v1/auth/session");
    expect(calls[0]?.headers["X-Client-Platform"]).toBe("electron");
    expect(store.blob?.toString()).toBe("enc:refresh-1");
    expect(session.securityLevel()).toBe("osKeystore");
  });

  test("refresh sends the refresh token in the body and stores the rotated one", async () => {
    const { session, store, calls } = setup([tokens(1), tokens(2)]);
    await session.login(credentials);
    expect(await session.refresh()).toEqual({
      accessToken: "access-2",
      expiresAt: EXPIRES,
    });
    expect(calls[1]?.body).toEqual({ refreshToken: "refresh-1" });
    expect(store.blob?.toString()).toBe("enc:refresh-2");
  });

  test("safeStorage unavailable: nothing is persisted and the session works in memory", async () => {
    const { session, store, calls } = setup(
      [tokens(1), tokens(2)],
      fakeSafeStorage({ isEncryptionAvailable: () => false }),
    );
    store.blob = Buffer.from("stale");
    await session.login(credentials);
    expect(store.blob).toBeUndefined();
    expect(session.securityLevel()).toBe("memoryOnly");
    await session.refresh();
    expect(calls[1]?.body).toEqual({ refreshToken: "refresh-1" });
    expect(store.blob).toBeUndefined();
  });

  test("plaintext fallback backend is refused like unavailable", async () => {
    const { session, store } = setup(
      [tokens(1)],
      fakeSafeStorage({ getSelectedStorageBackend: () => "basic_text" }),
    );
    await session.login(credentials);
    expect(store.blob).toBeUndefined();
    expect(session.securityLevel()).toBe("memoryOnly");
  });

  test("memory-only session is not restored by a new run", async () => {
    const { session } = setup(
      [],
      fakeSafeStorage({ isEncryptionAvailable: () => false }),
    );
    expect(await session.getToken()).toBeNull();
  });

  test("getToken restores from the encrypted blob once and never persists the access token", async () => {
    const { session, store, calls } = setup([tokens(2)]);
    store.blob = Buffer.from("enc:refresh-1");
    expect(await session.getToken()).toEqual({
      accessToken: "access-2",
      expiresAt: EXPIRES,
    });
    expect(calls[0]?.body).toEqual({ refreshToken: "refresh-1" });
    expect(store.blob.toString()).toBe("enc:refresh-2");
    expect(store.blob.toString()).not.toContain("access");
    expect(await session.getToken()).toEqual({
      accessToken: "access-2",
      expiresAt: EXPIRES,
    });
    expect(calls).toHaveLength(1);
  });

  test("getToken is null with no session", async () => {
    const { session } = setup([]);
    expect(await session.getToken()).toBeNull();
  });

  test("login failures map to stable codes", async () => {
    const run = async (
      reply: { status: number; body?: unknown } | "network-error",
    ) => {
      const { session } = setup([reply]);
      return session
        .login(credentials)
        .catch((e: unknown) => (e as SessionError).code);
    };
    expect(await run({ status: 401 })).toBe("INVALID_CREDENTIALS");
    expect(await run("network-error")).toBe("NETWORK_ERROR");
    expect(
      await run({
        status: 503,
        body: { error: { code: "UPSTREAM_UNAVAILABLE" } },
      }),
    ).toBe("NETWORK_ERROR");
    expect(await run({ status: 429 })).toBe("UNEXPECTED");
    expect(
      await run({
        status: 200,
        body: { accessToken: "a", expiresAt: EXPIRES },
      }),
    ).toBe("UNEXPECTED");
  });

  test("a rejected or reused refresh clears the stored credential; a network error keeps it", async () => {
    const { session, store } = setup([
      tokens(1),
      "network-error",
      {
        status: 401,
        body: { error: { details: { reason: "REFRESH_REUSED" } } },
      },
    ]);
    await session.login(credentials);
    await expect(session.refresh()).rejects.toMatchObject({
      code: "NETWORK_ERROR",
    });
    expect(store.blob).toBeDefined();
    await expect(session.refresh()).rejects.toMatchObject({
      code: "REFRESH_REUSED",
    });
    expect(store.blob).toBeUndefined();
    await expect(session.refresh()).rejects.toMatchObject({
      code: "NO_SESSION",
    });
  });

  test("concurrent refreshes share one Gateway call", async () => {
    const { session, calls } = setup([tokens(1), tokens(2)]);
    await session.login(credentials);
    await Promise.all([session.refresh(), session.refresh()]);
    expect(calls).toHaveLength(2);
  });

  test("logout calls the Gateway, clears everything and never rejects", async () => {
    const { session, store, calls } = setup([tokens(1), "network-error"]);
    await session.login(credentials);
    await expect(session.logout()).resolves.toBeUndefined();
    expect(calls[1]?.url).toBe("https://gw.test/api/v1/auth/logout");
    expect(store.blob).toBeUndefined();
    expect(await session.getToken()).toBeNull();
  });
});

describe("auth IPC handlers", () => {
  test("responses carry no refresh token and failures become stable-coded errors", async () => {
    const { session } = setup([tokens(1), { status: 401 }]);
    const handlers = createAuthIpcHandlers(
      session,
      (code) => new IpcHandlerError(code),
    );
    const login = await handlers["auth:login"]?.(credentials);
    expect(login).toEqual({ accessToken: "access-1", expiresAt: EXPIRES });
    expect(await handlers["auth:get-token"]?.({})).toEqual({
      accessToken: "access-1",
      expiresAt: EXPIRES,
    });
    await expect(handlers["auth:refresh"]?.({})).rejects.toMatchObject({
      code: "REFRESH_REJECTED",
    });
    expect(await handlers["auth:logout"]?.({})).toEqual({});
    expect(await handlers["auth:get-token"]?.({})).toEqual({
      accessToken: null,
    });
  });
});
