/**
 * Fake implementations of every Platform_Port (Requirement 30.2).
 *
 * Each fake satisfies the port contract and adds test controls (set state, emit events, inspect
 * calls). They hold state in memory only and never touch browser storage or the network.
 */
import {
  isPreferenceKey,
  isPrivateOrCredentialLike,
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
  type PlatformDetectionPort,
  type PlatformInfo,
  type PortResult,
  type PreferencesPort,
  type PushNotificationPayload,
  type PushPermissionState,
  type PushReadinessPort,
  type PushRegistration,
  type SecureStoragePort,
  type SecurityLevel,
  type Unsubscribe,
  type WindowInfo,
  type WindowInfoPort,
} from "@pantryloop/frontend/core/platform";

/** Small listener set whose unsubscribe functions are idempotent. */
class Listeners<T extends unknown[]> {
  private readonly set = new Set<(...args: T) => void>();

  add(listener: (...args: T) => void): Unsubscribe {
    this.set.add(listener);
    return () => {
      this.set.delete(listener);
    };
  }

  emit(...args: T): void {
    for (const listener of [...this.set]) listener(...args);
  }

  get size(): number {
    return this.set.size;
  }
}

export class FakePlatformDetection implements PlatformDetectionPort {
  constructor(
    public info: PlatformInfo = { kind: "web", operatingSystem: "unknown" },
  ) {}
  detect(): PlatformInfo {
    return this.info;
  }
}

export class FakeSecureStorage implements SecureStoragePort {
  private readonly values = new Map<string, string>();
  constructor(public securityLevel: SecurityLevel = "memory-only") {}

  get(key: string): Promise<PortResult<string | null>> {
    if (this.securityLevel === "none")
      return Promise.resolve(portUnavailable("unsupported-platform"));
    return Promise.resolve(portOk(this.values.get(key) ?? null));
  }
  set(key: string, value: string): Promise<PortResult<true>> {
    if (this.securityLevel === "none")
      return Promise.resolve(portUnavailable("unsupported-platform"));
    this.values.set(key, value);
    return Promise.resolve(portOk(true as const));
  }
  remove(key: string): Promise<PortResult<true>> {
    if (this.securityLevel === "none")
      return Promise.resolve(portUnavailable("unsupported-platform"));
    this.values.delete(key);
    return Promise.resolve(portOk(true as const));
  }
}

export class FakePreferences implements PreferencesPort {
  private readonly values = new Map<string, string>();

  get(key: string): Promise<PortResult<string | null>> {
    if (!isPreferenceKey(key))
      return Promise.resolve(portUnavailable("disallowed"));
    return Promise.resolve(portOk(this.values.get(key) ?? null));
  }
  set(key: string, value: string): Promise<PortResult<true>> {
    if (!isPreferenceKey(key) || isPrivateOrCredentialLike(value)) {
      return Promise.resolve(portUnavailable("disallowed"));
    }
    this.values.set(key, value);
    return Promise.resolve(portOk(true as const));
  }
  remove(key: string): Promise<PortResult<true>> {
    if (!isPreferenceKey(key))
      return Promise.resolve(portUnavailable("disallowed"));
    this.values.delete(key);
    return Promise.resolve(portOk(true as const));
  }
}

export class FakeCamera implements CameraPort {
  available = true;
  /** Result returned by the next `takePhoto` and `pickPhoto` calls. */
  photoResult: PortResult<CapturedPhoto> = portOk({
    blob: new Blob(["fake-photo"], { type: "image/jpeg" }),
    contentType: "image/jpeg",
  });
  takePhotoCalls = 0;
  pickPhotoCalls = 0;

  isAvailable(): Promise<boolean> {
    return Promise.resolve(this.available);
  }
  takePhoto(): Promise<PortResult<CapturedPhoto>> {
    this.takePhotoCalls += 1;
    return Promise.resolve(
      this.available
        ? this.photoResult
        : portUnavailable("unsupported-platform"),
    );
  }
  pickPhoto(): Promise<PortResult<CapturedPhoto>> {
    this.pickPhotoCalls += 1;
    return Promise.resolve(
      this.available
        ? this.photoResult
        : portUnavailable("unsupported-platform"),
    );
  }
}

export class FakeGeolocation implements GeolocationPort {
  available = true;
  /** Synthetic location (Ahmedabad area). */
  position: PortResult<GeoPosition> = portOk({
    latitude: 23.0225,
    longitude: 72.5714,
    accuracy: 10,
    timestamp: Date.UTC(2025, 0, 1),
  });

  isAvailable(): Promise<boolean> {
    return Promise.resolve(this.available);
  }
  getCurrentPosition(): Promise<PortResult<GeoPosition>> {
    return Promise.resolve(
      this.available ? this.position : portUnavailable("unsupported-platform"),
    );
  }
}

export class FakeNetworkStatus implements NetworkStatusPort {
  private readonly listeners = new Listeners<[boolean]>();
  private current: boolean;
  constructor(online = true) {
    this.current = online;
  }
  get online(): boolean {
    return this.current;
  }
  onChange(listener: (online: boolean) => void): Unsubscribe {
    return this.listeners.add(listener);
  }
  /** Test control. Notifies listeners only when the value changes. */
  setOnline(online: boolean): void {
    if (online === this.current) return;
    this.current = online;
    this.listeners.emit(online);
  }
}

export class FakePermissions implements PermissionsPort {
  private readonly states = new Map<PermissionName, PermissionState>();
  /** State a `request` moves a `prompt` permission to. */
  requestOutcome: PermissionState = "granted";
  openSettingsCalls = 0;

  setState(name: PermissionName, state: PermissionState): void {
    this.states.set(name, state);
  }
  check(name: PermissionName): Promise<PortResult<PermissionState>> {
    return Promise.resolve(portOk(this.states.get(name) ?? "prompt"));
  }
  request(name: PermissionName): Promise<PortResult<PermissionState>> {
    const current = this.states.get(name) ?? "prompt";
    if (current === "prompt") this.states.set(name, this.requestOutcome);
    return Promise.resolve(portOk(this.states.get(name) ?? current));
  }
  openSettings(): Promise<PortResult<true>> {
    this.openSettingsCalls += 1;
    return Promise.resolve(portOk(true as const));
  }
}

export class FakeExternalLinks implements ExternalLinkPort {
  /** URLs accepted by `open`, in order. */
  readonly opened: string[] = [];

  open(url: string): Promise<PortResult<true>> {
    let isHttps = false;
    try {
      isHttps = new URL(url).protocol === "https:";
    } catch {
      isHttps = false;
    }
    if (!isHttps) return Promise.resolve(portUnavailable("disallowed"));
    this.opened.push(url);
    return Promise.resolve(portOk(true as const));
  }
}

export class FakePushReadiness implements PushReadinessPort {
  private readonly listeners = new Listeners<[PushNotificationPayload]>();
  permissionState: PushPermissionState = "prompt";
  /** Outcome of `requestPermission` when the state is `prompt`. */
  requestOutcome: Exclude<PushPermissionState, "unsupported" | "prompt"> =
    "granted";
  registration: PushRegistration = { token: "fake-push-token" };
  registered = false;

  getPermissionState(): Promise<PushPermissionState> {
    return Promise.resolve(this.permissionState);
  }
  requestPermission(): Promise<PortResult<PushPermissionState>> {
    if (this.permissionState === "unsupported") {
      return Promise.resolve(portUnavailable("unsupported-platform"));
    }
    if (this.permissionState === "prompt")
      this.permissionState = this.requestOutcome;
    return Promise.resolve(portOk(this.permissionState));
  }
  register(): Promise<PortResult<PushRegistration>> {
    if (this.permissionState === "unsupported") {
      return Promise.resolve(portUnavailable("unsupported-platform"));
    }
    if (this.permissionState !== "granted") {
      return Promise.resolve(portUnavailable("permission-denied"));
    }
    this.registered = true;
    return Promise.resolve(portOk(this.registration));
  }
  unregister(): Promise<PortResult<true>> {
    this.registered = false;
    return Promise.resolve(portOk(true as const));
  }
  onNotificationReceived(
    listener: (payload: PushNotificationPayload) => void,
  ): Unsubscribe {
    return this.listeners.add(listener);
  }
  /** Test control. */
  receive(payload: PushNotificationPayload): void {
    this.listeners.emit(payload);
  }
}

export class FakeLifecycle implements LifecyclePort {
  private readonly events = new Listeners<[LifecycleEvent]>();
  private readonly backs = new Listeners<[]>();

  onEvent(listener: (event: LifecycleEvent) => void): Unsubscribe {
    return this.events.add(listener);
  }
  onBackRequest(listener: () => void): Unsubscribe {
    return this.backs.add(listener);
  }
  /** Test controls. */
  emit(event: LifecycleEvent): void {
    this.events.emit(event);
  }
  requestBack(): void {
    this.backs.emit();
  }
}

const DEFAULT_WINDOW: WindowInfo = {
  width: 1280,
  height: 800,
  safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
  chromeInsetTop: 0,
};

export class FakeWindowInfo implements WindowInfoPort {
  private readonly listeners = new Listeners<[WindowInfo]>();
  private info: WindowInfo;
  constructor(initial: WindowInfo = DEFAULT_WINDOW) {
    this.info = initial;
  }
  getInfo(): WindowInfo {
    return this.info;
  }
  onChange(listener: (info: WindowInfo) => void): Unsubscribe {
    return this.listeners.add(listener);
  }
  /** Test control. */
  setInfo(info: WindowInfo): void {
    this.info = info;
    this.listeners.emit(info);
  }
}

/** One fake for every Platform_Port, with the same shape as the production adapter set. */
export interface FakePlatformPorts {
  readonly platformDetection: FakePlatformDetection;
  readonly secureStorage: FakeSecureStorage;
  readonly preferences: FakePreferences;
  readonly camera: FakeCamera;
  readonly geolocation: FakeGeolocation;
  readonly networkStatus: FakeNetworkStatus;
  readonly permissions: FakePermissions;
  readonly externalLinks: FakeExternalLinks;
  readonly pushReadiness: FakePushReadiness;
  readonly lifecycle: FakeLifecycle;
  readonly windowInfo: FakeWindowInfo;
}

export function createFakePlatformPorts(): FakePlatformPorts {
  return {
    platformDetection: new FakePlatformDetection(),
    secureStorage: new FakeSecureStorage(),
    preferences: new FakePreferences(),
    camera: new FakeCamera(),
    geolocation: new FakeGeolocation(),
    networkStatus: new FakeNetworkStatus(),
    permissions: new FakePermissions(),
    externalLinks: new FakeExternalLinks(),
    pushReadiness: new FakePushReadiness(),
    lifecycle: new FakeLifecycle(),
    windowInfo: new FakeWindowInfo(),
  };
}
