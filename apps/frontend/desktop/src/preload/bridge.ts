// Desktop_Preload Bridge construction (PL-001 Requirements 27.1, 26.8).
// Pure and framework-free: no `electron` import and no Angular import. The IPC invoker is injected,
// so the exact surface exposed to the renderer can be unit-tested without Electron.
import {
  AuthGetTokenChannel,
  AuthLoginChannel,
  AuthLogoutChannel,
  AuthRefreshChannel,
  IPC_CHANNELS,
  SecureStorageDeleteChannel,
  SecureStorageReadChannel,
  SecureStorageWriteChannel,
  type AccessTokenResult,
  type AuthLoginRequest,
} from "@pantryloop/frontend/core/platform/desktop-contract";

/** Sends one request on an allowlisted channel and resolves with the main process response. */
export type IpcInvoker = (
  channel: string,
  payload: unknown,
) => Promise<unknown>;

/** The object exposed to the renderer as `window.pantryloopDesktop`. One method per allowlisted channel. */
export interface Bridge {
  readonly authLogin: (request: AuthLoginRequest) => Promise<unknown>;
  readonly authLogout: () => Promise<unknown>;
  readonly authRefresh: () => Promise<unknown>;
  readonly authGetToken: () => Promise<unknown>;
  readonly secureStorageRead: (request: { key: string }) => Promise<unknown>;
  readonly secureStorageWrite: (request: {
    key: string;
    value: string;
  }) => Promise<unknown>;
  readonly secureStorageDelete: (request: { key: string }) => Promise<unknown>;
}

export type { AccessTokenResult };

/**
 * Method name for each allowlisted channel. Typed as a complete record over the contract's channel
 * names, so adding a channel to the contract without a method here fails the type check.
 */
type ChannelName = (typeof IPC_CHANNELS)[number]["channel"];
export const BRIDGE_METHOD_BY_CHANNEL: {
  readonly [C in ChannelName]: keyof Bridge;
} = {
  [AuthLoginChannel.channel]: "authLogin",
  [AuthLogoutChannel.channel]: "authLogout",
  [AuthRefreshChannel.channel]: "authRefresh",
  [AuthGetTokenChannel.channel]: "authGetToken",
  [SecureStorageReadChannel.channel]: "secureStorageRead",
  [SecureStorageWriteChannel.channel]: "secureStorageWrite",
  [SecureStorageDeleteChannel.channel]: "secureStorageDelete",
};

/** Name under which the bridge is exposed. Must equal `DESKTOP_BRIDGE_GLOBAL` in `core/platform`. */
export const BRIDGE_GLOBAL_NAME = "pantryloopDesktop";

/**
 * Builds the Bridge. Each method fixes its channel, so the renderer cannot choose a channel name,
 * and only forwards the payload. Nothing from Electron or Node is reachable from the result.
 */
export function createBridge(invoke: IpcInvoker): Bridge {
  const call =
    (channel: string) =>
    (payload: unknown = {}): Promise<unknown> =>
      invoke(channel, payload);
  const bridge = {
    authLogin: call(AuthLoginChannel.channel),
    authLogout: () => call(AuthLogoutChannel.channel)(),
    authRefresh: () => call(AuthRefreshChannel.channel)(),
    authGetToken: () => call(AuthGetTokenChannel.channel)(),
    secureStorageRead: call(SecureStorageReadChannel.channel),
    secureStorageWrite: call(SecureStorageWriteChannel.channel),
    secureStorageDelete: call(SecureStorageDeleteChannel.channel),
  } satisfies Bridge;
  return Object.freeze(bridge);
}
