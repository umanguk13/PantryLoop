/**
 * Platform_Port interfaces (Requirement 24.1).
 *
 * Framework-free types only. Injection tokens live in `tokens.ts`.
 * Operations never throw for unsupported or failed capability use: they return
 * a `PortResult` carrying a typed `unavailable` outcome (Requirement 24.4).
 */

// ---------------------------------------------------------------- results

export const UNAVAILABLE_REASONS = [
  "unsupported-platform",
  "permission-denied",
  "permission-permanently-denied",
  "cancelled",
  "disallowed",
  "failed",
] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

export interface PortOk<T> {
  readonly status: "ok";
  readonly value: T;
}

export interface PortUnavailable {
  readonly status: "unavailable";
  readonly reason: UnavailableReason;
}

export type PortResult<T> = PortOk<T> | PortUnavailable;

export function portOk<T>(value: T): PortOk<T> {
  return { status: "ok", value };
}

export function portUnavailable(reason: UnavailableReason): PortUnavailable {
  return { status: "unavailable", reason };
}

/** Removes a registered listener. Safe to call more than once. */
export type Unsubscribe = () => void;

// ------------------------------------------------------ platform detection

export const PLATFORM_KINDS = ["web", "capacitor", "electron"] as const;
export type PlatformKind = (typeof PLATFORM_KINDS)[number];

export const OPERATING_SYSTEMS = [
  "android",
  "ios",
  "windows",
  "macos",
  "linux",
  "unknown",
] as const;
export type OperatingSystem = (typeof OPERATING_SYSTEMS)[number];

export interface PlatformInfo {
  readonly kind: PlatformKind;
  readonly operatingSystem: OperatingSystem;
}

export interface PlatformDetectionPort {
  /** Synchronous, side-effect free. */
  detect(): PlatformInfo;
}

// ---------------------------------------------------------- secure storage

/** How strongly the platform protects stored values (Requirement 24.6). */
export const SECURITY_LEVELS = ["os-keystore", "memory-only", "none"] as const;
export type SecurityLevel = (typeof SECURITY_LEVELS)[number];

export interface SecureStoragePort {
  /** Callers refuse to persist a credential when the level is insufficient. */
  readonly securityLevel: SecurityLevel;
  get(key: string): Promise<PortResult<string | null>>;
  set(key: string, value: string): Promise<PortResult<true>>;
  remove(key: string): Promise<PortResult<true>>;
}

// ------------------------------------------------------------- preferences

/**
 * Closed allowlist of preference keys (Requirement 24.5). Extending it is a
 * reviewed change. No key may hold Private_Data or a credential.
 */
export const PREFERENCE_KEYS = ["theme", "locale"] as const;
export type PreferenceKey = (typeof PREFERENCE_KEYS)[number];

export function isPreferenceKey(value: string): value is PreferenceKey {
  return (PREFERENCE_KEYS as readonly string[]).includes(value);
}

export interface PreferencesPort {
  /** A key outside the allowlist yields `unavailable` with reason `disallowed`. */
  get(key: string): Promise<PortResult<string | null>>;
  /** Refuses non-allowlisted keys and values classified as private or credential. */
  set(key: string, value: string): Promise<PortResult<true>>;
  remove(key: string): Promise<PortResult<true>>;
}

// ------------------------------------------------------------------ camera

export interface CapturedPhoto {
  readonly blob: Blob;
  readonly contentType: string;
}

export interface CameraPort {
  isAvailable(): Promise<boolean>;
  takePhoto(): Promise<PortResult<CapturedPhoto>>;
  pickPhoto(): Promise<PortResult<CapturedPhoto>>;
}

// ------------------------------------------------------------- geolocation

export interface GeoPosition {
  readonly latitude: number;
  readonly longitude: number;
  /** Metres. */
  readonly accuracy: number;
  /** Epoch milliseconds, UTC. */
  readonly timestamp: number;
}

export interface GeolocationPort {
  isAvailable(): Promise<boolean>;
  getCurrentPosition(): Promise<PortResult<GeoPosition>>;
}

// ---------------------------------------------------------- network status

export interface NetworkStatusPort {
  /** Current connectivity. */
  readonly online: boolean;
  /** Called on every change. Returns an unsubscribe function. */
  onChange(listener: (online: boolean) => void): Unsubscribe;
}

// ------------------------------------------------------------- permissions

export const PERMISSION_NAMES = [
  "camera",
  "geolocation",
  "notifications",
] as const;
export type PermissionName = (typeof PERMISSION_NAMES)[number];

export const PERMISSION_STATES = [
  "granted",
  "prompt",
  "denied",
  "permanently-denied",
] as const;
export type PermissionState = (typeof PERMISSION_STATES)[number];

export interface PermissionsPort {
  check(name: PermissionName): Promise<PortResult<PermissionState>>;
  /**
   * Requests the permission. Where the platform needs it, a rationale is shown
   * before the operating system prompt (Requirement 25.7).
   */
  request(name: PermissionName): Promise<PortResult<PermissionState>>;
  /** Routes the user to application settings. */
  openSettings(): Promise<PortResult<true>>;
}

// ---------------------------------------------------------- external links

export interface ExternalLinkPort {
  /**
   * Opens only `https:` URLs, outside the application window, with `noopener`
   * semantics (Requirement 24.7). Any other URL yields `unavailable` with
   * reason `disallowed`.
   */
  open(url: string): Promise<PortResult<true>>;
}

// --------------------------------------------------- push readiness (24.8)

export const PUSH_PERMISSION_STATES = [
  "unsupported",
  "prompt",
  "granted",
  "denied",
] as const;
export type PushPermissionState = (typeof PUSH_PERMISSION_STATES)[number];

/**
 * Notification payload handling carries only opaque identifiers, never
 * Private_Data. No title, body, address, phone or email fields exist here.
 */
export interface PushNotificationPayload {
  readonly notificationId: string;
  readonly resourceType?: string;
  readonly resourceId?: string;
}

/** Opaque registration handle. Contains no provider-specific type. */
export interface PushRegistration {
  readonly token: string;
}

export interface PushReadinessPort {
  getPermissionState(): Promise<PushPermissionState>;
  requestPermission(): Promise<PortResult<PushPermissionState>>;
  register(): Promise<PortResult<PushRegistration>>;
  unregister(): Promise<PortResult<true>>;
  /** Fires when a notification is received. Returns an unsubscribe function. */
  onNotificationReceived(
    listener: (payload: PushNotificationPayload) => void,
  ): Unsubscribe;
}

// --------------------------------------------------------------- lifecycle

export const LIFECYCLE_EVENTS = [
  "foreground",
  "background",
  "pause",
  "resume",
] as const;
export type LifecycleEvent = (typeof LIFECYCLE_EVENTS)[number];

export interface LifecyclePort {
  onEvent(listener: (event: LifecycleEvent) => void): Unsubscribe;
  /** Handles the hardware or window back request where one exists. */
  onBackRequest(listener: () => void): Unsubscribe;
}

// ------------------------------------------------- window and safe area

export interface SafeAreaInsets {
  /** CSS pixels. */
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface WindowInfo {
  readonly width: number;
  readonly height: number;
  readonly safeArea: SafeAreaInsets;
  /** Height reserved by custom window chrome (title bar), 0 when none. */
  readonly chromeInsetTop: number;
}

export interface WindowInfoPort {
  getInfo(): WindowInfo;
  onChange(listener: (info: WindowInfo) => void): Unsubscribe;
}
