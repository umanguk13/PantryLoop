// Pure security policy for Desktop_Main (PL-001 Requirements 26.5, 26.6).
// No `electron` import, so it is unit-tested directly.

import type { AllowedOrigins } from "./navigation-policy.ts";

/** Permissions that may be granted. Empty: every permission request is denied (Requirement 26.6). */
export const PERMISSION_ALLOWLIST: readonly string[] = [];

/** Decides a permission request or check. Denied unless the permission is on the allowlist. */
export function decidePermission(
  permission: string,
  allowlist: readonly string[] = PERMISSION_ALLOWLIST,
): boolean {
  return allowlist.includes(permission);
}

/** `<webview>` attachment is always denied (Requirement 26.5). */
export function shouldDenyWebviewAttach(): true {
  return true;
}

/** Builds the Content-Security-Policy header value. `connect-src` is limited to app and API origins. */
export function buildContentSecurityPolicy(allowed: AllowedOrigins): string {
  const connect = ["'self'", allowed.appOrigin, allowed.apiOrigin].filter(
    (o): o is string => o !== undefined && o !== "",
  );
  return [
    "default-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    `connect-src ${[...new Set(connect)].join(" ")}`,
  ].join("; ");
}

/**
 * Returns response headers with the CSP set, replacing any existing CSP header regardless of
 * header-name case.
 */
export function withContentSecurityPolicy(
  headers: Record<string, string[]> | undefined,
  allowed: AllowedOrigins,
): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() !== "content-security-policy") result[name] = value;
  }
  result["Content-Security-Policy"] = [buildContentSecurityPolicy(allowed)];
  return result;
}
