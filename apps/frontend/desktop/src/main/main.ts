import {
  app,
  BrowserWindow,
  ipcMain,
  safeStorage,
  session,
  shell,
} from "electron";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { join } from "node:path";
import {
  SESSION_DIR_MODE,
  SESSION_FILE_MODE,
  modeBitsEnforceable,
  resolveSessionBlobPath,
} from "./session-storage-location.ts";
import { createDisabledAutoUpdater } from "./auto-update.ts";
import { createMainWindow } from "./create-main-window.ts";
import {
  createAuthIpcHandlers,
  createDesktopSession,
} from "./desktop-session.ts";
import {
  IpcHandlerError,
  registerIpcHandlers,
  type IpcHandler,
  type IpcMainLike,
} from "./ipc-validation.ts";
import {
  decideNavigation,
  decideWindowOpen,
  parseApiOrigin,
} from "./navigation-policy.ts";
import {
  registerAppProtocol,
  registerAppSchemePrivileges,
} from "./register-protocol.ts";
import {
  decidePermission,
  shouldDenyWebviewAttach,
  withContentSecurityPolicy,
} from "./security-policy.ts";
import { createSecureStorageIpcHandlers } from "./secure-storage-handlers.ts";
import { APP_ORIGIN } from "./window-options.ts";

// Entry point of Desktop_Main.
registerAppSchemePrivileges();

// Gateway API origin used for requests. Taken from the environment until packaging (39.1) fixes it.
const allowedOrigins = {
  appOrigin: APP_ORIGIN,
  apiOrigin: parseApiOrigin(process.env["PANTRYLOOP_API_ORIGIN"]),
};

// Navigation policy (Requirements 26.3, 26.4): applies to every web contents, including frames.
app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    const decision = decideWindowOpen(url);
    if (decision.openExternal !== undefined)
      void shell.openExternal(decision.openExternal);
    return { action: "deny" };
  });
  const guard = (event: { preventDefault(): void }, url: string): void => {
    if (decideNavigation(url, allowedOrigins) === "cancel")
      event.preventDefault();
  };
  contents.on("will-navigate", (event, url) => guard(event, url));
  contents.on("will-frame-navigate", (event) => guard(event, event.url));
  contents.on("will-redirect", (event, url) => guard(event, url));
  // <webview> denial (Requirement 26.5).
  contents.on("will-attach-webview", (event) => {
    if (shouldDenyWebviewAttach()) event.preventDefault();
  });
  // Permission denial by default with an empty allowlist (Requirement 26.6).
  contents.session.setPermissionRequestHandler((_wc, permission, callback) =>
    callback(decidePermission(permission)),
  );
  contents.session.setPermissionCheckHandler((_wc, permission) =>
    decidePermission(permission),
  );
});

// Content-Security-Policy header on every response (Requirement 26.5).
function installCsp(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: withContentSecurityPolicy(
        details.responseHeaders,
        allowedOrigins,
      ),
    });
  });
}

// Auto-update is disabled in PL-001 (Requirement 28.4): the port never contacts an update server.
const autoUpdater = createDisabledAutoUpdater();

async function start(): Promise<void> {
  await app.whenReady();
  console.info(
    JSON.stringify({
      event: "auto_update.status",
      status: autoUpdater.getStatus(),
    }),
  );
  installCsp();
  // Every handler goes through the sender and payload gate. Only the channel name of an ignored
  // message is logged. Secure-storage channels are implemented by a later task.
  const userDataDir = app.getPath("userData");
  const blobPath = resolveSessionBlobPath(userDataDir, path);
  const desktopSession = createDesktopSession({
    gatewayOrigin: allowedOrigins.apiOrigin ?? "",
    fetch: (url, init) => fetch(url, init),
    safeStorage,
    store: {
      read: async () => {
        try {
          return await readFile(blobPath);
        } catch {
          return undefined;
        }
      },
      write: async (blob) => {
        await mkdir(userDataDir, { recursive: true, mode: SESSION_DIR_MODE });
        await writeFile(blobPath, blob, { mode: SESSION_FILE_MODE });
        // `mode` applies only on create. Tighten existing entries. Windows relies on the profile ACL.
        if (modeBitsEnforceable(process.platform)) {
          await chmod(userDataDir, SESSION_DIR_MODE);
          await chmod(blobPath, SESSION_FILE_MODE);
        }
      },
      remove: () => rm(blobPath, { force: true }),
    },
  });
  // One ciphertext file per validated key. Keys match /^[a-z0-9][a-z0-9._-]*$/, so no separators.
  const secureDir = join(app.getPath("userData"), "secure");
  const keyPath = (key: string): string => join(secureDir, `${key}.bin`);
  const handlers: Record<string, IpcHandler> = {
    ...createAuthIpcHandlers(
      desktopSession,
      (code) => new IpcHandlerError(code),
    ),
    ...createSecureStorageIpcHandlers(safeStorage, {
      read: async (key) => {
        try {
          return await readFile(keyPath(key));
        } catch {
          return undefined;
        }
      },
      write: async (key, blob) => {
        await mkdir(secureDir, { recursive: true });
        await writeFile(keyPath(key), blob, { mode: 0o600 });
      },
      remove: (key) => rm(keyPath(key), { force: true }),
    }),
  };
  registerIpcHandlers(
    ipcMain as unknown as IpcMainLike,
    handlers,
    APP_ORIGIN,
    (channel) =>
      console.warn(JSON.stringify({ event: "ipc.ignored_channel", channel })),
  );
  // Packaged layout (apps/frontend/desktop/scripts/bundle.mjs): main.js, preload.js and web/ are siblings.
  registerAppProtocol(join(__dirname, "web"));
  const window = createMainWindow(
    (options) => new BrowserWindow(options),
    join(__dirname, "preload.js"),
  );
  await window.loadURL(`${APP_ORIGIN}/`);
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

void start();
