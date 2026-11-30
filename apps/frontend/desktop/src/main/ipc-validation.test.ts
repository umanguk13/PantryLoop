import { IPC_INVALID_PAYLOAD } from "@pantryloop/frontend/core/platform/desktop-contract";
import { describe, expect, test, vi } from "vitest";
import {
  gateIpcMessage,
  IPC_UNAUTHORIZED_SENDER,
  isValidIpcSender,
  registerIpcHandlers,
  validateIpcPayload,
  type IpcHandlerResult,
  type IpcMainLike,
  type IpcSenderEvent,
} from "./ipc-validation.ts";

const APP = "app://pantryloop";

function eventFrom(url: string, isMain = true): IpcSenderEvent {
  const frame = { url };
  return {
    senderFrame: frame,
    sender: { mainFrame: isMain ? frame : { url: APP } },
  };
}

describe("isValidIpcSender", () => {
  test("accepts the main frame at the app origin", () => {
    expect(isValidIpcSender(eventFrom(`${APP}/index.html`), APP)).toBe(true);
  });
  test("rejects a sub-frame at the app origin", () => {
    expect(isValidIpcSender(eventFrom(`${APP}/`, false), APP)).toBe(false);
  });
  test.each([
    "https://evil.example/",
    "app://other/",
    "http://pantryloop/",
    "not a url",
    "",
  ])("rejects main frame at %s", (url) => {
    expect(isValidIpcSender(eventFrom(url), APP)).toBe(false);
  });
  test("rejects a missing sender frame", () => {
    expect(
      isValidIpcSender({ senderFrame: null, sender: { mainFrame: {} } }, APP),
    ).toBe(false);
  });
});

describe("validateIpcPayload", () => {
  test("accepts a valid payload", () => {
    expect(
      validateIpcPayload("secure-storage:read", { key: "prefs.theme" }),
    ).toEqual({
      ok: true,
      data: { key: "prefs.theme" },
    });
  });
  test("rejects an invalid payload with the stable code", () => {
    expect(validateIpcPayload("secure-storage:read", { key: "../x" })).toEqual({
      ok: false,
      code: IPC_INVALID_PAYLOAD,
    });
  });
});

describe("gateIpcMessage", () => {
  test("ignores a non-allowlisted channel and logs only its name", () => {
    const log = vi.fn();
    const decision = gateIpcMessage(
      eventFrom(`${APP}/`),
      "shell:exec",
      { cmd: "secret" },
      APP,
      log,
    );
    expect(decision).toEqual({ kind: "ignored" });
    expect(log).toHaveBeenCalledExactlyOnceWith("shell:exec");
  });
  test("rejects a bad sender before parsing the payload", () => {
    const decision = gateIpcMessage(
      eventFrom("https://evil.example/"),
      "auth:logout",
      {},
      APP,
      vi.fn(),
    );
    expect(decision).toEqual({
      kind: "rejected",
      code: IPC_UNAUTHORIZED_SENDER,
    });
  });
  test("rejects an invalid payload and accepts a valid one", () => {
    expect(
      gateIpcMessage(
        eventFrom(`${APP}/`),
        "auth:logout",
        { x: 1 },
        APP,
        vi.fn(),
      ),
    ).toEqual({
      kind: "rejected",
      code: IPC_INVALID_PAYLOAD,
    });
    expect(
      gateIpcMessage(eventFrom(`${APP}/`), "auth:logout", {}, APP, vi.fn()),
    ).toEqual({
      kind: "accepted",
      data: {},
    });
  });
});

describe("registerIpcHandlers", () => {
  function fakeIpcMain(): {
    ipc: IpcMainLike;
    listeners: Map<
      string,
      (e: IpcSenderEvent, p: unknown) => Promise<IpcHandlerResult>
    >;
  } {
    const listeners = new Map<
      string,
      (e: IpcSenderEvent, p: unknown) => Promise<IpcHandlerResult>
    >();
    return { ipc: { handle: (c, l) => void listeners.set(c, l) }, listeners };
  }

  test("runs the handler only after validation and never registers unknown channels", async () => {
    const { ipc, listeners } = fakeIpcMain();
    const handler = vi.fn(() => ({ value: null }));
    const log = vi.fn();
    registerIpcHandlers(
      ipc,
      { "secure-storage:read": handler, "fs:read": vi.fn() },
      APP,
      log,
    );
    expect([...listeners.keys()]).toEqual(["secure-storage:read"]);
    expect(log).toHaveBeenCalledWith("fs:read");

    const listener = listeners.get("secure-storage:read");
    if (listener === undefined) throw new Error("not registered");
    expect(
      await listener(eventFrom("https://evil.example/"), { key: "a" }),
    ).toEqual({
      ok: false,
      code: IPC_UNAUTHORIZED_SENDER,
    });
    expect(await listener(eventFrom(`${APP}/`), { key: 1 })).toEqual({
      ok: false,
      code: IPC_INVALID_PAYLOAD,
    });
    expect(handler).not.toHaveBeenCalled();
    expect(await listener(eventFrom(`${APP}/`), { key: "a" })).toEqual({
      ok: true,
      data: { value: null },
    });
    expect(handler).toHaveBeenCalledExactlyOnceWith({ key: "a" });
  });
});
