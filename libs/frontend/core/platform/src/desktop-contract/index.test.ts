import { expect, test } from "vitest";
import {
  AuthGetTokenChannel,
  AuthLoginChannel,
  AuthLogoutChannel,
  AuthRefreshChannel,
  IPC_CHANNELS,
  IPC_CHANNEL_NAMES,
  SecureStorageDeleteChannel,
  SecureStorageReadChannel,
  SecureStorageWriteChannel,
  findIpcChannel,
} from "./index.ts";

const token = { accessToken: "a", expiresAt: "2030-01-01T00:00:00.000Z" };

test("defines seven unique channels", () => {
  expect(IPC_CHANNELS).toHaveLength(7);
  expect(new Set(IPC_CHANNEL_NAMES).size).toBe(7);
});

test("login validates request and response strictly", () => {
  expect(
    AuthLoginChannel.request.safeParse({ email: "a@b.c", password: "x" })
      .success,
  ).toBe(true);
  expect(
    AuthLoginChannel.request.safeParse({
      email: "a@b.c",
      password: "x",
      extra: 1,
    }).success,
  ).toBe(false);
  expect(AuthLoginChannel.request.safeParse({ email: "a@b.c" }).success).toBe(
    false,
  );
  expect(AuthLoginChannel.response.safeParse(token).success).toBe(true);
  expect(
    AuthLoginChannel.response.safeParse({ ...token, refreshToken: "r" })
      .success,
  ).toBe(false);
});

test("logout, refresh and get-token schemas", () => {
  expect(AuthLogoutChannel.request.safeParse({}).success).toBe(true);
  expect(AuthLogoutChannel.request.safeParse({ a: 1 }).success).toBe(false);
  expect(AuthRefreshChannel.response.safeParse(token).success).toBe(true);
  expect(
    AuthGetTokenChannel.response.safeParse({ accessToken: null }).success,
  ).toBe(true);
  expect(AuthGetTokenChannel.response.safeParse(token).success).toBe(true);
  expect(
    AuthGetTokenChannel.response.safeParse({ accessToken: "" }).success,
  ).toBe(false);
});

test("secure storage schemas reject unsafe keys and refresh-token keys", () => {
  expect(
    SecureStorageReadChannel.request.safeParse({ key: "prefs.theme" }).success,
  ).toBe(true);
  for (const key of ["", "../x", "A", "refresh-token", "a/b", "x".repeat(65)]) {
    expect(SecureStorageReadChannel.request.safeParse({ key }).success).toBe(
      false,
    );
    expect(SecureStorageDeleteChannel.request.safeParse({ key }).success).toBe(
      false,
    );
  }
  expect(
    SecureStorageWriteChannel.request.safeParse({ key: "k", value: "v" })
      .success,
  ).toBe(true);
  expect(
    SecureStorageWriteChannel.request.safeParse({ key: "k", value: 1 }).success,
  ).toBe(false);
  expect(
    SecureStorageReadChannel.response.safeParse({ value: null }).success,
  ).toBe(true);
  expect(
    SecureStorageWriteChannel.response.safeParse({ stored: false }).success,
  ).toBe(true);
  expect(SecureStorageDeleteChannel.response.safeParse({}).success).toBe(true);
});

test("findIpcChannel only resolves allowlisted names", () => {
  expect(findIpcChannel("auth:login")).toBe(AuthLoginChannel);
  expect(findIpcChannel("shell:open")).toBeUndefined();
  expect(findIpcChannel(42)).toBeUndefined();
  expect(findIpcChannel("__proto__")).toBeUndefined();
});
