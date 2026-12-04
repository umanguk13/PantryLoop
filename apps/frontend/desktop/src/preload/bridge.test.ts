import { expect, test } from "vitest";
import { IPC_CHANNEL_NAMES } from "@pantryloop/frontend/core/platform/desktop-contract";
import {
  BRIDGE_GLOBAL_NAME,
  BRIDGE_METHOD_BY_CHANNEL,
  createBridge,
} from "./bridge.ts";

const FORBIDDEN = [
  "ipcRenderer",
  "require",
  "process",
  "fs",
  "shell",
  "invoke",
  "send",
  "on",
];

test("exposes exactly one method per allowlisted channel and nothing else", () => {
  const bridge = createBridge(async () => ({}));
  expect(Object.keys(BRIDGE_METHOD_BY_CHANNEL).sort()).toEqual(
    [...IPC_CHANNEL_NAMES].sort(),
  );
  expect(Object.keys(bridge).sort()).toEqual(
    Object.values(BRIDGE_METHOD_BY_CHANNEL).sort(),
  );
  for (const name of FORBIDDEN) expect(name in bridge).toBe(false);
  for (const value of Object.values(bridge))
    expect(typeof value).toBe("function");
});

test("each method invokes its own fixed channel with the payload", async () => {
  const calls: Array<[string, unknown]> = [];
  const bridge = createBridge(async (channel, payload) => {
    calls.push([channel, payload]);
    return { ok: true };
  });
  await bridge.authLogin({ email: "a@b.c", password: "x" });
  await bridge.authLogout();
  await bridge.secureStorageWrite({ key: "k", value: "v" });
  expect(calls).toEqual([
    ["auth:login", { email: "a@b.c", password: "x" }],
    ["auth:logout", {}],
    ["secure-storage:write", { key: "k", value: "v" }],
  ]);
});

test("every method maps to the channel in the allowlist table", async () => {
  const seen: string[] = [];
  const bridge = createBridge(async (channel) => {
    seen.push(channel);
    return {};
  });
  for (const [channel, method] of Object.entries(BRIDGE_METHOD_BY_CHANNEL)) {
    seen.length = 0;
    await (bridge[method] as (p?: unknown) => Promise<unknown>)({});
    expect(seen).toEqual([channel]);
  }
});

test("bridge is frozen and its name matches the renderer's detection constant", () => {
  const bridge = createBridge(async () => ({}));
  expect(Object.isFrozen(bridge)).toBe(true);
  // Must equal DESKTOP_BRIDGE_GLOBAL in core/platform (apps may not import that entry point).
  expect(BRIDGE_GLOBAL_NAME).toBe("pantryloopDesktop");
});
