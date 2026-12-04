import { isAbsolute, relative, resolve, sep } from "node:path";
import { APP_ORIGIN } from "./window-options.ts";

// Pure path resolver for the `app://pantryloop` protocol (PL-001 Requirement 26.2, OD-F9).
// No `electron` import, so it is unit-tested directly.

export type ProtocolResolution =
  | { readonly ok: true; readonly filePath: string }
  | { readonly ok: false; readonly reason: ProtocolRejection };

export type ProtocolRejection =
  | "INVALID_URL"
  | "WRONG_ORIGIN"
  | "INVALID_ENCODING"
  | "FORBIDDEN_CHARACTER"
  | "PATH_TRAVERSAL"
  | "OUTSIDE_ROOT";

const APP_URL = new URL(APP_ORIGIN);
const INDEX_FILE = "index.html";

/**
 * Resolves a request URL to a file inside `rootDir` (the packaged application directory).
 * Anything that could escape the root is rejected. A request for `/` or for a path without a
 * file extension (an Angular route) resolves to `index.html`.
 */
export function resolveProtocolPath(
  rootDir: string,
  requestUrl: string,
): ProtocolResolution {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return { ok: false, reason: "INVALID_URL" };
  }
  if (url.protocol !== APP_URL.protocol || url.host !== APP_URL.host) {
    return { ok: false, reason: "WRONG_ORIGIN" };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return { ok: false, reason: "INVALID_ENCODING" };
  }
  // Backslashes, NUL, control characters and drive-letter colons have no place in an app path.
  // eslint-disable-next-line no-control-regex -- intentional control character rejection
  if (/[\\\u0000-\u001f:]/.test(decoded)) {
    return { ok: false, reason: "FORBIDDEN_CHARACTER" };
  }
  // The URL parser already collapses plain ".." segments, but encoded forms decode to them here.
  const segments = decoded.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.includes("..")) {
    return { ok: false, reason: "PATH_TRAVERSAL" };
  }

  const last = segments[segments.length - 1];
  const isRoute = last === undefined || !last.includes(".");
  const target = isRoute ? [INDEX_FILE] : segments;

  const root = resolve(rootDir);
  const filePath = resolve(root, ...target);
  const rel = relative(root, filePath);
  if (
    rel === "" ||
    rel.startsWith(`..${sep}`) ||
    rel === ".." ||
    isAbsolute(rel)
  ) {
    return { ok: false, reason: "OUTSIDE_ROOT" };
  }
  return { ok: true, filePath };
}
