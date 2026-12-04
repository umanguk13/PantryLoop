/**
 * Desktop IPC contract (PL-001 Requirement 27.6). Single source of channel
 * names, request schemas and response schemas for the Desktop_Preload,
 * Desktop_Main and the renderer adapter. No Angular or Electron import.
 *
 * Requirement 27.7: no channel returns a refresh token. Login, refresh and
 * logout run in the Desktop_Main, which keeps the refresh token itself. The
 * only token a response may carry is the short-lived access token.
 */
import { z, type ZodType } from "zod";

export interface IpcChannelDef<Req, Res> {
  readonly channel: string;
  readonly request: ZodType<Req>;
  readonly response: ZodType<Res>;
}

/** Stable code returned when a payload fails its channel schema (Requirement 27.3). */
export const IPC_INVALID_PAYLOAD = "IPC_INVALID_PAYLOAD";

const empty = z.strictObject({});

const accessTokenResult = z.strictObject({
  accessToken: z.string().min(1),
  /** ISO 8601 UTC instant at which the access token expires. */
  expiresAt: z.iso.datetime(),
});

/**
 * Keys usable with secure storage. A closed lowercase shape that cannot carry
 * path separators. Refresh-token keys are refused so the renderer can never
 * read or write one (Requirement 27.7).
 */
export const SECURE_STORAGE_KEY_MAX_LENGTH = 64;
export const SECURE_STORAGE_VALUE_MAX_LENGTH = 4096;

export const secureStorageKeySchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*$/)
  .max(SECURE_STORAGE_KEY_MAX_LENGTH)
  .refine((key) => !key.includes("refresh"), {
    message: "refresh token keys are not accessible from the renderer",
  });

const secureStorageValueSchema = z
  .string()
  .max(SECURE_STORAGE_VALUE_MAX_LENGTH);

export type AuthLoginRequest = { email: string; password: string };
export type AccessTokenResult = { accessToken: string; expiresAt: string };

export const AuthLoginChannel: IpcChannelDef<
  AuthLoginRequest,
  AccessTokenResult
> = {
  channel: "auth:login",
  request: z.strictObject({
    email: z.string().min(1).max(320),
    password: z.string().min(1).max(1024),
  }),
  response: accessTokenResult,
};

export const AuthLogoutChannel: IpcChannelDef<
  Record<string, never>,
  Record<string, never>
> = {
  channel: "auth:logout",
  request: empty,
  response: empty,
};

export const AuthRefreshChannel: IpcChannelDef<
  Record<string, never>,
  AccessTokenResult
> = {
  channel: "auth:refresh",
  request: empty,
  response: accessTokenResult,
};

/** Returns the current in-memory access token, or `null` when there is no session. */
export const AuthGetTokenChannel: IpcChannelDef<
  Record<string, never>,
  { accessToken: string; expiresAt: string } | { accessToken: null }
> = {
  channel: "auth:get-token",
  request: empty,
  response: z.union([
    accessTokenResult,
    z.strictObject({ accessToken: z.null() }),
  ]),
};

export const SecureStorageReadChannel: IpcChannelDef<
  { key: string },
  { value: string | null }
> = {
  channel: "secure-storage:read",
  request: z.strictObject({ key: secureStorageKeySchema }),
  response: z.strictObject({ value: secureStorageValueSchema.nullable() }),
};

export const SecureStorageWriteChannel: IpcChannelDef<
  { key: string; value: string },
  { stored: boolean }
> = {
  channel: "secure-storage:write",
  request: z.strictObject({
    key: secureStorageKeySchema,
    value: secureStorageValueSchema,
  }),
  /** `false` when safeStorage is unavailable and nothing was persisted (Requirement 24.5). */
  response: z.strictObject({ stored: z.boolean() }),
};

export const SecureStorageDeleteChannel: IpcChannelDef<
  { key: string },
  Record<string, never>
> = {
  channel: "secure-storage:delete",
  request: z.strictObject({ key: secureStorageKeySchema }),
  response: empty,
};

/** Closed allowlist. A channel absent from this list is ignored by the Desktop_Main (27.4). */
export const IPC_CHANNELS = [
  AuthLoginChannel,
  AuthLogoutChannel,
  AuthRefreshChannel,
  AuthGetTokenChannel,
  SecureStorageReadChannel,
  SecureStorageWriteChannel,
  SecureStorageDeleteChannel,
] as const;

export const IPC_CHANNEL_NAMES: readonly string[] = IPC_CHANNELS.map(
  (c) => c.channel,
);

/** Looks a channel up by name. Returns `undefined` for anything not allowlisted. */
export function findIpcChannel(
  name: unknown,
): IpcChannelDef<unknown, unknown> | undefined {
  if (typeof name !== "string") return undefined;
  return IPC_CHANNELS.find((c) => c.channel === name) as
    IpcChannelDef<unknown, unknown> | undefined;
}
