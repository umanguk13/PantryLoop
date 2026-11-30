// Electron SessionStrategy for Desktop_Main (PL-001 Requirements 16.4, 16.5, 27.7; ADR-0008 decision 3).
// Pure and free of any `electron` import: `safeStorage`, `fetch` and the blob store are injected.
//
// - Sign-in, refresh and sign-out calls to the Gateway are made here, never in the renderer.
// - The refresh token lives in this module's memory and, when the OS can protect it, as a
//   `safeStorage`-encrypted blob in the injected store. It never appears in a return value.
// - The access token is returned to the caller (the auth IPC handlers) and kept only in memory.
// - When `safeStorage` is unavailable or reports a plaintext fallback, nothing is persisted and the
//   session is memory-only for this run.

export const SESSION_FAILURE_CODES = [
  "INVALID_CREDENTIALS",
  "NO_SESSION",
  "REFRESH_REJECTED",
  "REFRESH_REUSED",
  "NETWORK_ERROR",
  "UNEXPECTED",
] as const;
export type SessionFailureCode = (typeof SESSION_FAILURE_CODES)[number];

export type SessionSecurityLevel = "osKeystore" | "memoryOnly";

export interface AccessGrant {
  readonly accessToken: string;
  readonly expiresAt: string;
}

/** Thrown by session operations. Carries only a stable code, never a server message. */
export class SessionError extends Error {
  constructor(readonly code: SessionFailureCode) {
    super(code);
    this.name = "SessionError";
  }
}

/** The subset of Electron's `safeStorage` used here. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
  /** Linux only. `basic_text` (and `unknown`) mean the key is not protected by the OS. */
  getSelectedStorageBackend?(): string;
}

/** Holds the encrypted refresh-token blob. Only ciphertext is ever passed to it. */
export interface EncryptedBlobStore {
  read(): Promise<Buffer | undefined>;
  write(blob: Buffer): Promise<void>;
  remove(): Promise<void>;
}

export interface FetchResponseLike {
  readonly status: number;
  json(): Promise<unknown>;
}
export type FetchLike = (
  url: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<FetchResponseLike>;

export interface DesktopSessionOptions {
  /** Gateway origin, for example `https://api.example.test`. No trailing path. */
  readonly gatewayOrigin: string;
  readonly fetch: FetchLike;
  readonly safeStorage: SafeStorageLike;
  readonly store: EncryptedBlobStore;
  readonly requestTimeoutMs?: number;
}

export interface DesktopSession {
  login(credentials: { email: string; password: string }): Promise<AccessGrant>;
  refresh(): Promise<AccessGrant>;
  /** Current in-memory access token. Restores from the encrypted blob once per run. */
  getToken(): Promise<AccessGrant | null>;
  /** Never rejects. */
  logout(): Promise<void>;
  securityLevel(): SessionSecurityLevel;
}

const PATHS = {
  session: "/api/v1/auth/session",
  refresh: "/api/v1/auth/refresh",
  logout: "/api/v1/auth/logout",
} as const;
const DEFAULT_TIMEOUT_MS = 10_000;

const TRANSIENT_ERROR_CODES: ReadonlySet<string> = new Set([
  "UPSTREAM_UNAVAILABLE",
  "UPSTREAM_TIMEOUT",
  "AUTH_PROVIDER_UNAVAILABLE",
]);

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

/** True only when the OS protects the key. Plaintext fallbacks and probe errors count as unavailable. */
export function canPersistSecurely(safeStorage: SafeStorageLike): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    const backend = safeStorage.getSelectedStorageBackend?.();
    return backend !== "basic_text" && backend !== "unknown";
  } catch {
    return false;
  }
}

interface Reply {
  readonly status: number;
  readonly body: unknown;
}

export function createDesktopSession(
  options: DesktopSessionOptions,
): DesktopSession {
  const { safeStorage, store } = options;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;

  let refreshToken: string | undefined;
  let access: AccessGrant | undefined;
  let persisted = false;
  let restoreAttempted = false;
  let inFlight: Promise<AccessGrant> | undefined;

  async function post(path: string, body: unknown): Promise<Reply> {
    try {
      const response = await options.fetch(`${options.gatewayOrigin}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Client-Platform": "electron",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        parsed = undefined;
      }
      return { status: response.status, body: parsed };
    } catch {
      throw new SessionError("NETWORK_ERROR");
    }
  }

  async function dropPersisted(): Promise<void> {
    persisted = false;
    try {
      await store.remove();
    } catch {
      // Best effort. The blob is ciphertext and the in-memory credential is already gone.
    }
  }

  async function clearAll(): Promise<void> {
    refreshToken = undefined;
    access = undefined;
    await dropPersisted();
  }

  /** Persists the refresh token only when the OS protects it. Otherwise removes any old blob. */
  async function persist(token: string): Promise<void> {
    if (!canPersistSecurely(safeStorage)) {
      await dropPersisted();
      return;
    }
    try {
      await store.write(safeStorage.encryptString(token));
      persisted = true;
    } catch {
      await dropPersisted();
    }
  }

  async function accept(reply: Reply): Promise<AccessGrant> {
    const body = asRecord(reply.body);
    const { accessToken, expiresAt, refreshToken: rotated } = body;
    if (
      typeof accessToken !== "string" ||
      accessToken.length === 0 ||
      typeof expiresAt !== "string" ||
      Number.isNaN(Date.parse(expiresAt)) ||
      typeof rotated !== "string" ||
      rotated.length === 0
    ) {
      throw new SessionError("UNEXPECTED");
    }
    refreshToken = rotated;
    access = { accessToken, expiresAt: new Date(expiresAt).toISOString() };
    await persist(rotated);
    return access;
  }

  function transientOrUnexpected(reply: Reply): SessionError {
    const code = asRecord(asRecord(reply.body)["error"])["code"];
    if (
      (typeof code === "string" && TRANSIENT_ERROR_CODES.has(code)) ||
      reply.status >= 502
    ) {
      return new SessionError("NETWORK_ERROR");
    }
    return new SessionError("UNEXPECTED");
  }

  async function loadPersisted(): Promise<void> {
    if (refreshToken !== undefined || !canPersistSecurely(safeStorage)) return;
    try {
      const blob = await store.read();
      if (blob === undefined) return;
      refreshToken = safeStorage.decryptString(blob);
      persisted = true;
    } catch {
      // Undecryptable (key changed, corrupt): treat as no session.
      await dropPersisted();
    }
  }

  async function doRefresh(): Promise<AccessGrant> {
    if (refreshToken === undefined) throw new SessionError("NO_SESSION");
    const reply = await post(PATHS.refresh, { refreshToken });
    if (reply.status === 200) return accept(reply);
    if (reply.status === 401) {
      const reason = asRecord(
        asRecord(asRecord(reply.body)["error"])["details"],
      )["reason"];
      await clearAll();
      throw new SessionError(
        reason === "REFRESH_REUSED" ? "REFRESH_REUSED" : "REFRESH_REJECTED",
      );
    }
    throw transientOrUnexpected(reply);
  }

  function refresh(): Promise<AccessGrant> {
    // One refresh at a time: the credential is single-use.
    inFlight ??= (async () => {
      try {
        if (refreshToken === undefined) await loadPersisted();
        return await doRefresh();
      } finally {
        inFlight = undefined;
      }
    })();
    return inFlight;
  }

  return {
    async login(credentials) {
      const reply = await post(PATHS.session, {
        email: credentials.email,
        password: credentials.password,
      });
      if (reply.status === 200) return accept(reply);
      if (reply.status === 401) throw new SessionError("INVALID_CREDENTIALS");
      throw transientOrUnexpected(reply);
    },

    refresh,

    async getToken() {
      if (access !== undefined) return access;
      if (restoreAttempted) return null;
      restoreAttempted = true;
      try {
        return await refresh();
      } catch {
        return null;
      }
    },

    async logout() {
      const token = refreshToken;
      try {
        if (token !== undefined)
          await post(PATHS.logout, { refreshToken: token });
      } catch {
        // Sign-out never rejects; credentials are cleared below regardless.
      }
      await clearAll();
    },

    securityLevel() {
      return persisted || canPersistSecurely(safeStorage)
        ? "osKeystore"
        : "memoryOnly";
    },
  };
}

/** Builds the auth IPC handlers over a session. Failures throw `IpcHandlerError` with a stable code. */
export function createAuthIpcHandlers(
  session: DesktopSession,
  toError: (code: string) => Error,
): Record<string, (data: unknown) => Promise<unknown>> {
  const guard =
    <T>(run: (data: unknown) => Promise<T>) =>
    async (data: unknown): Promise<T> => {
      try {
        return await run(data);
      } catch (error) {
        throw toError(
          error instanceof SessionError ? error.code : "UNEXPECTED",
        );
      }
    };
  return {
    "auth:login": guard((data) =>
      session.login(data as { email: string; password: string }),
    ),
    "auth:refresh": guard(() => session.refresh()),
    "auth:logout": guard(async () => {
      await session.logout();
      return {};
    }),
    "auth:get-token": guard(
      async () => (await session.getToken()) ?? { accessToken: null },
    ),
  };
}
