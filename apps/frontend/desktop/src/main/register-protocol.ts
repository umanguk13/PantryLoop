import { net, protocol } from "electron";
import { pathToFileURL } from "node:url";
import { resolveProtocolPath } from "./protocol-path.ts";

export const APP_SCHEME = "app";

/** Must run before `app.whenReady()`. */
export function registerAppSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ]);
}

/** Serves files from `rootDir` only. Must run after `app.whenReady()`. */
export function registerAppProtocol(rootDir: string): void {
  protocol.handle(APP_SCHEME, async (request) => {
    const resolved = resolveProtocolPath(rootDir, request.url);
    if (!resolved.ok) {
      return new Response("Forbidden", { status: 403 });
    }
    return net.fetch(pathToFileURL(resolved.filePath).toString());
  });
}
