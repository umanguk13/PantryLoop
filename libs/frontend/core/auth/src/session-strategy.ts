/**
 * `SessionStrategy`: the per-platform part of authentication (Requirements 15.5, 16.1 to 16.5,
 * 16.8, 16.10; ADR-0008).
 *
 * One implementation file per platform:
 * - `web-cookie`: the Gateway keeps the refresh credential in an httpOnly cookie. JavaScript never
 *   reads or stores it. Calls are credentialed and go only to the Gateway auth endpoints. Renewal
 *   takes a cross-tab lock because the cookie is single-use.
 * - `capacitor-keychain`: the refresh credential lives only in a `SecureStoragePort` backed by iOS
 *   Keychain or Android Keystore. Never `@capacitor/preferences` or web storage.
 * - `electron-safe-storage`: the Desktop_Main holds the refresh credential encrypted with
 *   `safeStorage` and makes the Gateway calls. The renderer never sees it. When `safeStorage`
 *   is unavailable or reports a plaintext fallback, nothing is persisted and the session is
 *   memory-only.
 *
 * The access token is held in memory by the `AuthAdapter` on every platform. A strategy hands it
 * to the adapter inside a `SessionGrant` and never writes it to any storage, URL, log or event.
 * The adapter serializes calls to `renew`, so a strategy needs no single-flight logic of its own.
 */
import { InjectionToken } from "@angular/core";
import type { LoginCredentials } from "./auth-adapter.ts";

export const SESSION_STRATEGY_KINDS = [
  "web-cookie",
  "capacitor-keychain",
  "electron-safe-storage",
] as const;
export type SessionStrategyKind = (typeof SESSION_STRATEGY_KINDS)[number];

/**
 * How the refresh credential is protected right now.
 * - `httpOnlyCookie`: held by the browser, unreadable by script (web).
 * - `osKeystore`: Keychain, Keystore, or `safeStorage` backed by an OS key (native).
 * - `memoryOnly`: not persisted; the session ends with the process (fallback).
 */
export const SESSION_SECURITY_LEVELS = [
  "httpOnlyCookie",
  "osKeystore",
  "memoryOnly",
] as const;
export type SessionSecurityLevel = (typeof SESSION_SECURITY_LEVELS)[number];

/** What a successful sign-in, restore or renewal yields. Holds no refresh credential. */
export interface SessionGrant {
  readonly accessToken: string;
  /** ISO 8601 UTC expiry from the Gateway response. Used only to schedule a refresh. */
  readonly expiresAt: string;
}

/** Stable failure codes. Never a server message. */
export const SESSION_FAILURE_CODES = [
  "INVALID_CREDENTIALS",
  "NO_SESSION",
  "REFRESH_REJECTED",
  "REFRESH_REUSED",
  "NETWORK_ERROR",
  "UNEXPECTED",
] as const;
export type SessionFailureCode = (typeof SESSION_FAILURE_CODES)[number];

export type SessionStrategyResult =
  | { readonly ok: true; readonly grant: SessionGrant }
  | { readonly ok: false; readonly code: SessionFailureCode };

/** Failures after which the stored refresh credential is no longer usable. */
export const CREDENTIAL_ENDING_FAILURES: readonly SessionFailureCode[] = [
  "NO_SESSION",
  "REFRESH_REJECTED",
  "REFRESH_REUSED",
];

export interface SessionStrategy {
  readonly kind: SessionStrategyKind;

  /**
   * `POST /api/v1/auth/session`. Stores the refresh credential where this platform allows, or
   * keeps it in memory when the platform cannot protect it.
   */
  signIn(credentials: LoginCredentials): Promise<SessionStrategyResult>;

  /**
   * Obtains a new access token from the stored credential after relaunch or reload.
   * Returns `NO_SESSION` when there is none.
   */
  restore(): Promise<SessionStrategyResult>;

  /**
   * `POST /api/v1/auth/refresh`. Rotates the stored credential. A rejected or already-used
   * credential returns `REFRESH_REJECTED` or `REFRESH_REUSED`.
   */
  renew(): Promise<SessionStrategyResult>;

  /**
   * `POST /api/v1/auth/logout` then clears the stored credential. Clears even when the call
   * fails. Never rejects.
   */
  signOut(): Promise<void>;

  /** Removes the stored credential without calling the Gateway. Never rejects. */
  clearCredentials(): Promise<void>;

  /**
   * How the refresh credential is protected now. Read it again after sign-in: Electron can drop to
   * `memoryOnly` at runtime when `safeStorage` is unavailable.
   */
  securityLevel(): Promise<SessionSecurityLevel>;

  /** True when the proactive refresh schedule must pause while the app is in the background. */
  readonly suspendsRenewalInBackground: boolean;
}

/** Provided once at startup from platform detection (Requirement 15.5). */
export const SESSION_STRATEGY = new InjectionToken<SessionStrategy>(
  "SESSION_STRATEGY",
);

/** The strategy kind for each platform kind, so selection stays one lookup. */
export const SESSION_STRATEGY_BY_PLATFORM = {
  web: "web-cookie",
  capacitor: "capacitor-keychain",
  electron: "electron-safe-storage",
} as const satisfies Record<string, SessionStrategyKind>;

/** True when the failure means the stored credential can no longer be used. */
export function endsCredential(code: SessionFailureCode): boolean {
  return CREDENTIAL_ENDING_FAILURES.includes(code);
}
