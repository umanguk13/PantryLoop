// Pure navigation policy for Desktop_Main (PL-001 Requirements 26.3, 26.4, 32.2).
// No `electron` import, so it is unit-tested directly.

/** The origins a window may navigate to: the application origin and the Gateway API origin. */
export interface AllowedOrigins {
  readonly appOrigin: string;
  readonly apiOrigin?: string | undefined;
}

export type NavigationDecision = "allow" | "cancel";

export type WindowOpenDecision =
  | { readonly action: "deny"; readonly openExternal?: undefined }
  | { readonly action: "deny"; readonly openExternal: string };

/**
 * Key that identifies an origin. `URL.origin` is the string "null" for non-special schemes such
 * as `app:`, so protocol and host are compared explicitly. Returns undefined for anything that is
 * not an absolute URL with a host.
 */
function originKey(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.host === "") return undefined;
  return `${url.protocol}//${url.host}`;
}

/** Decides whether any frame may navigate to `targetUrl`. Everything else is cancelled. */
export function decideNavigation(
  targetUrl: string,
  allowed: AllowedOrigins,
): NavigationDecision {
  const target = originKey(targetUrl);
  if (target === undefined) return "cancel";
  const permitted = [allowed.appOrigin, allowed.apiOrigin]
    .filter((o): o is string => o !== undefined)
    .map(originKey);
  return permitted.includes(target) ? "allow" : "cancel";
}

/**
 * External-link policy: only absolute `https:` URLs with a host and no embedded credentials may
 * be handed to the operating system browser.
 */
export function isAllowedExternalLink(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.host !== "" &&
    url.username === "" &&
    url.password === ""
  );
}

/**
 * Every `window.open` / new-window request is denied. An allowed `https:` link is additionally
 * reported in `openExternal` so the caller can pass it to `shell.openExternal`.
 */
export function decideWindowOpen(targetUrl: string): WindowOpenDecision {
  return isAllowedExternalLink(targetUrl)
    ? { action: "deny", openExternal: new URL(targetUrl).href }
    : { action: "deny" };
}

/**
 * Parses a configured API origin (for example from the environment). Only an `https:` origin, or
 * `http:` on loopback for local development, is accepted; anything else yields undefined.
 */
export function parseApiOrigin(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === "") return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol === "https:" || (url.protocol === "http:" && loopback))
    return url.origin;
  return undefined;
}
