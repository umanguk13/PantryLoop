/**
 * Refresh-credential cookie helpers and client-platform selection (PL-002 task 9.5;
 * R35, R36, R37). No dependency: the Cookie header is parsed here.
 */

export type ClientPlatform = "web" | "capacitor" | "electron";
export type DeliveryMode = "cookie" | "body";
export type SameSiteSetting = "strict" | "lax" | "none";

export const CLIENT_PLATFORM_HEADER = "x-client-platform";
export const AUTH_COOKIE_PATH = "/api/v1/auth";
/** Used when AUTH_REFRESH_COOKIE_NAME is unset. */
export const DEFAULT_REFRESH_COOKIE_NAME = "pantryloop_refresh";
/** Used when AUTH_COOKIE_SAME_SITE is unset. */
export const DEFAULT_COOKIE_SAME_SITE: SameSiteSetting = "lax";

/** Missing or unknown values mean `web`. The header is client-declared and never unlocks more. */
export function resolveClientPlatform(
  header: string | undefined,
): ClientPlatform {
  const value = header?.trim().toLowerCase();
  return value === "capacitor" || value === "electron" ? value : "web";
}

export function deliveryModeFor(platform: ClientPlatform): DeliveryMode {
  return platform === "web" ? "cookie" : "body";
}

/** Returns the first value of the named cookie, or undefined. Malformed pairs are skipped. */
export function readCookie(
  cookieHeader: string | undefined,
  name: string,
): string | undefined {
  if (cookieHeader === undefined) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    try {
      const decoded = decodeURIComponent(value);
      return decoded === "" ? undefined : decoded;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export interface CookieSettings {
  readonly name: string;
  readonly sameSite: SameSiteSetting;
  /** False only for local development. SameSite=None always forces Secure. */
  readonly secure: boolean;
}

function attributes(settings: CookieSettings): string[] {
  const sameSite =
    settings.sameSite.charAt(0).toUpperCase() + settings.sameSite.slice(1);
  const attrs = [
    `Path=${AUTH_COOKIE_PATH}`,
    "HttpOnly",
    `SameSite=${sameSite}`,
  ];
  if (settings.secure || settings.sameSite === "none") attrs.push("Secure");
  return attrs;
}

/** Session cookie (no Max-Age: the lifetime is not decided in the spec). */
export function serializeRefreshCookie(
  settings: CookieSettings,
  refreshToken: string,
): string {
  return [
    `${settings.name}=${encodeURIComponent(refreshToken)}`,
    ...attributes(settings),
  ].join("; ");
}

export function serializeClearCookie(settings: CookieSettings): string {
  return [
    `${settings.name}=`,
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    ...attributes(settings),
  ].join("; ");
}
