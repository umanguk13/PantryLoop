import {
  isPreferenceKey,
  portOk,
  portUnavailable,
  type CameraPort,
  type CapturedPhoto,
  type ExternalLinkPort,
  type GeolocationPort,
  type GeoPosition,
  type LifecycleEvent,
  type LifecyclePort,
  type NetworkStatusPort,
  type PermissionName,
  type PermissionsPort,
  type PermissionState,
  type PortResult,
  type PortUnavailable,
  type PreferencesPort,
  type PushNotificationPayload,
  type PushPermissionState,
  type PushReadinessPort,
  type PushRegistration,
  type SecureStoragePort,
  type SecurityLevel,
  type Unsubscribe,
  type UnavailableReason,
} from "../ports.ts";
import {
  isPrivateOrCredentialLike,
  MAX_PREFERENCE_VALUE_LENGTH,
  WEB_PREFERENCE_PREFIX,
} from "../web/web-preferences.ts";
import type {
  CapacitorBridge,
  CapacitorListenerHandle,
  CapacitorMedia,
  CapacitorPermissionState,
} from "./capacitor-bridge.ts";

const noop = (): void => undefined;

/** How long `register()` waits for the native token before reporting `failed`. */
export const PUSH_REGISTRATION_TIMEOUT_MS = 10_000;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message.toLowerCase();
  return typeof error === "string" ? error.toLowerCase() : "";
}

/** Maps a native plugin failure to a stable reason. Never forwards the native message. */
export function mapNativeError(error: unknown): UnavailableReason {
  const message = messageOf(error);
  if (message.includes("cancel")) return "cancelled";
  if (message.includes("denied") || message.includes("not authorized")) {
    return "permission-denied";
  }
  return "failed";
}

/**
 * Registers a native listener whose handle arrives asynchronously. Unsubscribing before the handle
 * arrives removes it on arrival. Calling the returned function again does nothing.
 */
function subscribeAsync(
  add: () => Promise<CapacitorListenerHandle>,
): Unsubscribe {
  let active = true;
  let handle: CapacitorListenerHandle | undefined;
  const attach = (h: CapacitorListenerHandle): void => {
    if (active) handle = h;
    else void h.remove().catch(noop);
  };
  try {
    add().then(attach).catch(noop);
  } catch {
    // A synchronous plugin failure leaves the listener inert.
  }
  return () => {
    if (!active) return;
    active = false;
    if (handle) void handle.remove().catch(noop);
  };
}

// ----------------------------------------------------------- preferences

/**
 * `@capacitor/preferences` behind the same closed key allowlist and value screen as the web
 * adapter (Requirement 24.5). It stores UI preferences only, never a credential (Requirement 16.3).
 */
export class CapacitorPreferences implements PreferencesPort {
  constructor(private readonly bridge: CapacitorBridge) {}

  async get(key: string): Promise<PortResult<string | null>> {
    if (!isPreferenceKey(key)) return portUnavailable("disallowed");
    try {
      return portOk(
        await this.bridge.preferences.get(WEB_PREFERENCE_PREFIX + key),
      );
    } catch {
      return portUnavailable("failed");
    }
  }

  async set(key: string, value: string): Promise<PortResult<true>> {
    if (
      !isPreferenceKey(key) ||
      typeof value !== "string" ||
      value.length > MAX_PREFERENCE_VALUE_LENGTH ||
      isPrivateOrCredentialLike(value)
    ) {
      return portUnavailable("disallowed");
    }
    try {
      await this.bridge.preferences.set(WEB_PREFERENCE_PREFIX + key, value);
      return portOk(true as const);
    } catch {
      return portUnavailable("failed");
    }
  }

  async remove(key: string): Promise<PortResult<true>> {
    if (!isPreferenceKey(key)) return portUnavailable("disallowed");
    try {
      await this.bridge.preferences.remove(WEB_PREFERENCE_PREFIX + key);
      return portOk(true as const);
    } catch {
      return portUnavailable("failed");
    }
  }
}

// ---------------------------------------------------------- secure storage

/** Same key shape the desktop IPC contract accepts, so one key works on every native platform. */
const SECURE_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Same cap as the desktop contract's secure-storage value limit. */
const SECURE_VALUE_MAX_LENGTH = 4096;

/**
 * Keychain / Keystore storage through the secure-storage plugin (OD-F8, Requirement 16.3).
 * The level is `os-keystore` only on a native platform with the native plugin. Anywhere else
 * nothing is persisted and every call reports `unsupported-platform`, so a credential is never
 * written to web storage by accident. Plugin messages are never forwarded.
 */
export class CapacitorSecureStorage implements SecureStoragePort {
  readonly securityLevel: SecurityLevel;

  constructor(private readonly bridge: CapacitorBridge) {
    let available = false;
    try {
      available = bridge.secureStorage.isAvailable();
    } catch {
      available = false;
    }
    this.securityLevel = available ? "os-keystore" : "none";
  }

  async get(key: string): Promise<PortResult<string | null>> {
    const guard = this.guard(key);
    if (guard) return guard;
    try {
      return portOk(await this.bridge.secureStorage.get(key));
    } catch {
      return portUnavailable("failed");
    }
  }

  async set(key: string, value: string): Promise<PortResult<true>> {
    const guard = this.guard(key);
    if (guard) return guard;
    if (typeof value !== "string" || value.length > SECURE_VALUE_MAX_LENGTH) {
      return portUnavailable("disallowed");
    }
    try {
      await this.bridge.secureStorage.set(key, value);
      return portOk(true as const);
    } catch {
      return portUnavailable("failed");
    }
  }

  async remove(key: string): Promise<PortResult<true>> {
    const guard = this.guard(key);
    if (guard) return guard;
    try {
      await this.bridge.secureStorage.remove(key);
      return portOk(true as const);
    } catch {
      return portUnavailable("failed");
    }
  }

  private guard(key: string): PortUnavailable | undefined {
    if (this.securityLevel !== "os-keystore") {
      return portUnavailable("unsupported-platform");
    }
    if (typeof key !== "string" || !SECURE_KEY_PATTERN.test(key)) {
      return portUnavailable("disallowed");
    }
    return undefined;
  }
}

// ---------------------------------------------------------- external links

/** Opens `https:` URLs in the system browser view (SFSafariViewController or Custom Tabs). */
export class CapacitorExternalLinks implements ExternalLinkPort {
  constructor(private readonly bridge: CapacitorBridge) {}

  async open(url: string): Promise<PortResult<true>> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return portUnavailable("disallowed");
    }
    if (parsed.protocol !== "https:") return portUnavailable("disallowed");
    try {
      await this.bridge.browser.open(parsed.href);
      return portOk(true as const);
    } catch {
      return portUnavailable("failed");
    }
  }
}

// ---------------------------------------------------------- network status

/**
 * Connectivity from `@capacitor/network`. `online` is synchronous, so it holds the last known
 * value (optimistic `true` until the first native reading arrives) and listeners fire on change.
 */
export class CapacitorNetworkStatus implements NetworkStatusPort {
  private current = true;
  private readonly listeners = new Set<(online: boolean) => void>();

  constructor(private readonly bridge: CapacitorBridge) {
    this.start();
  }

  get online(): boolean {
    return this.current;
  }

  onChange(listener: (online: boolean) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private start(): void {
    const apply = (connected: boolean): void => {
      if (connected === this.current) return;
      this.current = connected;
      for (const listener of [...this.listeners]) listener(connected);
    };
    try {
      this.bridge.network
        .getStatus()
        .then((s) => apply(s.connected))
        .catch(noop);
      // The adapter lives for the whole app session, so the native listener is never removed.
      this.bridge.network.onStatusChange((s) => apply(s.connected)).catch(noop);
    } catch {
      // Keeps the optimistic default.
    }
  }
}

// ------------------------------------------------------------------ camera

export class CapacitorCamera implements CameraPort {
  constructor(private readonly bridge: CapacitorBridge) {}

  isAvailable(): Promise<boolean> {
    return Promise.resolve(this.bridge.isPluginAvailable("Camera"));
  }

  takePhoto(): Promise<PortResult<CapturedPhoto>> {
    return this.capture(() => this.bridge.camera.takePhoto());
  }

  pickPhoto(): Promise<PortResult<CapturedPhoto>> {
    return this.capture(() => this.bridge.camera.choosePhoto());
  }

  private async capture(
    acquire: () => Promise<CapacitorMedia | undefined>,
  ): Promise<PortResult<CapturedPhoto>> {
    if (!this.bridge.isPluginAvailable("Camera")) {
      return portUnavailable("unsupported-platform");
    }
    let media: CapacitorMedia | undefined;
    try {
      media = await acquire();
    } catch (error) {
      return portUnavailable(mapNativeError(error));
    }
    if (!media?.webPath) return portUnavailable("cancelled");
    try {
      const blob = await this.bridge.readBlob(media.webPath);
      if (!blob.type.startsWith("image/")) return portUnavailable("disallowed");
      return portOk({ blob, contentType: blob.type });
    } catch {
      return portUnavailable("failed");
    }
  }
}

// ------------------------------------------------------------- geolocation

export class CapacitorGeolocation implements GeolocationPort {
  constructor(private readonly bridge: CapacitorBridge) {}

  isAvailable(): Promise<boolean> {
    return Promise.resolve(this.bridge.isPluginAvailable("Geolocation"));
  }

  async getCurrentPosition(): Promise<PortResult<GeoPosition>> {
    if (!this.bridge.isPluginAvailable("Geolocation")) {
      return portUnavailable("unsupported-platform");
    }
    try {
      const p = await this.bridge.geolocation.getCurrentPosition();
      return portOk({
        latitude: p.coords.latitude,
        longitude: p.coords.longitude,
        accuracy: p.coords.accuracy,
        timestamp: p.timestamp,
      });
    } catch (error) {
      const reason = mapNativeError(error);
      return portUnavailable(reason === "cancelled" ? "failed" : reason);
    }
  }
}

// ------------------------------------------------------------ permissions

const PLUGIN_OF: Record<
  PermissionName,
  "Camera" | "Geolocation" | "PushNotifications"
> = {
  camera: "Camera",
  geolocation: "Geolocation",
  notifications: "PushNotifications",
};

/**
 * Capacitor reports `prompt-with-rationale` after one refusal (the OS will still prompt) and
 * `denied` once the OS will not prompt again, which is also what iOS reports after any refusal.
 */
function mapPermissionState(state: CapacitorPermissionState): PermissionState {
  switch (state) {
    case "granted":
      return "granted";
    case "prompt":
      return "prompt";
    case "prompt-with-rationale":
      return "denied";
    default:
      return "permanently-denied";
  }
}

/**
 * Runtime permissions through the Capacitor plugins. `request` never prompts when the OS would
 * ignore the call (granted, or permanently denied), and re-reads the state after a prompt so a
 * refusal is classified as retryable or permanent. The rationale dialog is the caller's job:
 * `runPermissionFlow` shows it before calling `request`.
 */
export class CapacitorPermissions implements PermissionsPort {
  constructor(private readonly bridge: CapacitorBridge) {}

  async check(name: PermissionName): Promise<PortResult<PermissionState>> {
    if (!this.bridge.isPluginAvailable(PLUGIN_OF[name])) {
      return portUnavailable("unsupported-platform");
    }
    try {
      return portOk(
        mapPermissionState(await this.bridge.permissions.check(name)),
      );
    } catch {
      return portUnavailable("failed");
    }
  }

  async request(name: PermissionName): Promise<PortResult<PermissionState>> {
    const before = await this.check(name);
    if (before.status === "unavailable") return before;
    if (before.value === "granted" || before.value === "permanently-denied") {
      return before;
    }
    try {
      await this.bridge.permissions.request(name);
      return portOk(
        mapPermissionState(await this.bridge.permissions.check(name)),
      );
    } catch {
      return portUnavailable("failed");
    }
  }

  async openSettings(): Promise<PortResult<true>> {
    const open = this.bridge.permissions.openSettings;
    if (!open) return portUnavailable("unsupported-platform");
    try {
      await open.call(this.bridge.permissions);
      return portOk(true as const);
    } catch {
      return portUnavailable("failed");
    }
  }
}

// --------------------------------------------------------- push readiness

function mapPushState(state: CapacitorPermissionState): PushPermissionState {
  if (state === "granted") return "granted";
  if (state === "denied") return "denied";
  return "prompt";
}

/**
 * Extracts the opaque identifiers the port allows. A notification whose data lacks a string
 * `notificationId` yields `undefined` and is dropped. Titles, bodies and any other field never
 * reach application code (Requirement 24.8).
 */
export function toPushPayload(
  data: unknown,
): PushNotificationPayload | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const d = data as Record<string, unknown>;
  const id = d["notificationId"];
  if (typeof id !== "string" || id.length === 0) return undefined;
  const type = d["resourceType"];
  const resource = d["resourceId"];
  return {
    notificationId: id,
    ...(typeof type === "string" ? { resourceType: type } : {}),
    ...(typeof resource === "string" ? { resourceId: resource } : {}),
  };
}

/**
 * `@capacitor/push-notifications` readiness. Registration needs the push provider configuration
 * file supplied at release time (PL-014), which is deliberately absent from the repository, so
 * `register()` is a no-op failure path until then and never throws.
 */
export class CapacitorPushReadiness implements PushReadinessPort {
  constructor(
    private readonly bridge: CapacitorBridge,
    private readonly registrationTimeoutMs: number = PUSH_REGISTRATION_TIMEOUT_MS,
  ) {}

  async getPermissionState(): Promise<PushPermissionState> {
    if (!this.bridge.isPluginAvailable("PushNotifications")) {
      return "unsupported";
    }
    try {
      return mapPushState(await this.bridge.push.checkPermissions());
    } catch {
      return "unsupported";
    }
  }

  async requestPermission(): Promise<PortResult<PushPermissionState>> {
    if (!this.bridge.isPluginAvailable("PushNotifications")) {
      return portUnavailable("unsupported-platform");
    }
    try {
      return portOk(mapPushState(await this.bridge.push.requestPermissions()));
    } catch {
      return portUnavailable("failed");
    }
  }

  async register(): Promise<PortResult<PushRegistration>> {
    const state = await this.getPermissionState();
    if (state === "unsupported") return portUnavailable("unsupported-platform");
    if (state !== "granted") return portUnavailable("permission-denied");

    let settle: (result: PortResult<PushRegistration>) => void = noop;
    const outcome = new Promise<PortResult<PushRegistration>>((resolve) => {
      settle = resolve;
    });
    const offToken = subscribeAsync(() =>
      this.bridge.push.onRegistration((token) =>
        settle(
          token.length > 0 ? portOk({ token }) : portUnavailable("failed"),
        ),
      ),
    );
    const offError = subscribeAsync(() =>
      this.bridge.push.onRegistrationError(() =>
        settle(portUnavailable("failed")),
      ),
    );
    const timer = setTimeout(
      () => settle(portUnavailable("failed")),
      this.registrationTimeoutMs,
    );
    try {
      await this.bridge.push.register();
    } catch {
      settle(portUnavailable("failed"));
    }
    try {
      return await outcome;
    } finally {
      clearTimeout(timer);
      offToken();
      offError();
    }
  }

  async unregister(): Promise<PortResult<true>> {
    if (!this.bridge.isPluginAvailable("PushNotifications")) {
      return portUnavailable("unsupported-platform");
    }
    try {
      await this.bridge.push.unregister();
      return portOk(true as const);
    } catch {
      return portUnavailable("failed");
    }
  }

  onNotificationReceived(
    listener: (payload: PushNotificationPayload) => void,
  ): Unsubscribe {
    if (!this.bridge.isPluginAvailable("PushNotifications")) return noop;
    return subscribeAsync(() =>
      this.bridge.push.onNotification((data) => {
        const payload = toPushPayload(data);
        if (payload) listener(payload);
      }),
    );
  }
}

// --------------------------------------------------------------- lifecycle

/** App state and hardware back button from `@capacitor/app`. */
export class CapacitorLifecycle implements LifecyclePort {
  constructor(private readonly bridge: CapacitorBridge) {}

  onEvent(listener: (event: LifecycleEvent) => void): Unsubscribe {
    return subscribeAsync(() =>
      this.bridge.app.onStateChange((isActive) => {
        // Mirrors the web adapter: each transition reports both the visibility and pause events.
        listener(isActive ? "foreground" : "background");
        listener(isActive ? "resume" : "pause");
      }),
    );
  }

  onBackRequest(listener: () => void): Unsubscribe {
    return subscribeAsync(() => this.bridge.app.onBackButton(listener));
  }
}
