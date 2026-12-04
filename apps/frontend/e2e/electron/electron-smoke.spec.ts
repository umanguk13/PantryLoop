/* eslint-disable no-restricted-syntax, no-restricted-properties -- the test deliberately drives navigation and window.open in the renderer to prove they are blocked */
// Validates: Requirements 26.8, 27.4, 32.3
// Electron smoke test (PL-001 task 39.7). Launches the built Desktop_Main from
// dist/apps/frontend/desktop/app with Playwright's Electron driver and checks the renderer
// security baseline. Build first with `pnpm nx run desktop:build`.
//
// This drives the unpackaged app directory with the dev Electron binary. The packaged binary has the
// `EnableNodeCliInspectArguments` fuse off (task 39.4), so Playwright cannot attach to it; the
// fuse state is covered by the packaged-binary inspection test (task 39.6).
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Playwright loads this file as CommonJS, so `__dirname` is available and `import.meta` is not.
const APP_DIR = resolve(
  __dirname,
  "../../../../dist/apps/frontend/desktop/app",
);
const APP_ORIGIN_PREFIX = "app://pantryloop";
const ALLOWLISTED_CHANNELS = [
  "auth:login",
  "auth:logout",
  "auth:refresh",
  "auth:get-token",
  "secure-storage:read",
  "secure-storage:write",
  "secure-storage:delete",
];
const BRIDGE_METHODS = [
  "authGetToken",
  "authLogin",
  "authLogout",
  "authRefresh",
  "secureStorageDelete",
  "secureStorageRead",
  "secureStorageWrite",
];

let userDataDir = "";
let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  if (!existsSync(join(APP_DIR, "main.js"))) {
    throw new Error(
      `Built app not found at ${APP_DIR}. Run: pnpm nx run desktop:build`,
    );
  }
  userDataDir = mkdtempSync(join(tmpdir(), "pl-electron-smoke-"));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // A set ELECTRON_RUN_AS_NODE would start Node instead of the app.
    if (value !== undefined && key !== "ELECTRON_RUN_AS_NODE") env[key] = value;
  }
  app = await electron.launch({
    args: [APP_DIR, `--user-data-dir=${userDataDir}`],
    env,
    timeout: 30_000,
  });
  page = await app.firstWindow();
  await page.waitForURL(`${APP_ORIGIN_PREFIX}/**`, { timeout: 30_000 });
  await page.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  await app?.close();
  if (userDataDir !== "") rmSync(userDataDir, { recursive: true, force: true });
});

test("renderer has no require, process or ipcRenderer", async () => {
  const globals = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      require: typeof w["require"],
      process: typeof w["process"],
      ipcRenderer: typeof w["ipcRenderer"],
      module: typeof w["module"],
      electron: typeof w["electron"],
    };
  });
  expect(globals).toEqual({
    require: "undefined",
    process: "undefined",
    ipcRenderer: "undefined",
    module: "undefined",
    electron: "undefined",
  });
});

test("preload bridge exposes only the allowlisted methods and no raw channel access", async () => {
  const shape = await page.evaluate(() => {
    const bridge = (window as unknown as Record<string, unknown>)[
      "pantryloopDesktop"
    ] as Record<string, unknown> | undefined;
    if (bridge === undefined) return undefined;
    return {
      keys: Object.keys(bridge).sort(),
      hasInvoke: "invoke" in bridge,
      hasSend: "send" in bridge,
      hasIpcRenderer: "ipcRenderer" in bridge,
    };
  });
  expect(shape).toEqual({
    keys: BRIDGE_METHODS,
    hasInvoke: false,
    hasSend: false,
    hasIpcRenderer: false,
  });
});

test("a non-allowlisted channel is rejected and an allowlisted channel validates its payload", async () => {
  // The bridge fixes the channel per method, so the renderer cannot name an arbitrary channel.
  const result = await page.evaluate(async () => {
    const bridge = (
      window as unknown as Record<string, Record<string, unknown>>
    )["pantryloopDesktop"] as Record<string, unknown>;
    const arbitrary = bridge["not-allowlisted"] ?? bridge["evil:channel"];
    const invalid = await (
      bridge["secureStorageRead"] as (p: unknown) => Promise<unknown>
    )({
      key: "NOT A VALID KEY",
      extra: true,
    });
    return { arbitraryType: typeof arbitrary, invalid };
  });
  expect(result.arbitraryType).toBe("undefined");
  expect(result.invalid).toEqual({ ok: false, code: "IPC_INVALID_PAYLOAD" });

  // Main process side: every application invoke handler is on the allowlist, so a message on any
  // other channel has no handler and is ignored. Electron registers its own internal handlers
  // with UPPER_SNAKE names (for example IMPORT_SHARED_TEXTURE_...); those are not application channels.
  const registered = await app.evaluate(({ ipcMain }) => {
    const handlers = (
      ipcMain as unknown as { _invokeHandlers?: Map<string, unknown> }
    )._invokeHandlers;
    return handlers === undefined ? undefined : [...handlers.keys()].sort();
  });
  expect(registered).toBeDefined();
  const appChannels = (registered ?? []).filter(
    (channel) => !/^[A-Z0-9_]+$/.test(channel),
  );
  expect(appChannels.sort()).toEqual([...ALLOWLISTED_CHANNELS].sort());
});

test("external navigation is blocked", async () => {
  const before = page.url();
  await page.evaluate(() => {
    window.location.href = "https://external.invalid/";
  });
  await page.waitForTimeout(1500);
  expect(page.url()).toBe(before);
  expect(page.url().startsWith(APP_ORIGIN_PREFIX)).toBe(true);
});

test("window.open is denied and opens no window", async () => {
  // http: is used so the policy cannot hand the URL to the OS browser (only https: is forwarded).
  const opened = await page.evaluate(
    () => window.open("http://external.invalid/") !== null,
  );
  await page.waitForTimeout(500);
  expect(opened).toBe(false);
  expect(app.windows()).toHaveLength(1);
});

test("the Content-Security-Policy header is present on app responses", async () => {
  const csp = await page.evaluate(async () => {
    const response = await fetch("/index.html");
    return response.headers.get("content-security-policy");
  });
  expect(csp).not.toBeNull();
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
});
