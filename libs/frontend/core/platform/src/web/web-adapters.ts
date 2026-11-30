import {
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
  type OperatingSystem,
  type PermissionName,
  type PermissionsPort,
  type PermissionState,
  type PlatformDetectionPort,
  type PlatformInfo,
  type PortResult,
  type PushNotificationPayload,
  type PushPermissionState,
  type PushReadinessPort,
  type PushRegistration,
  type SecureStoragePort,
  type SecurityLevel,
  type Unsubscribe,
  type WindowInfo,
  type WindowInfoPort,
} from "../ports.ts";

const noop: Unsubscribe = () => undefined;

function listen(
  target: EventTarget | undefined,
  type: string,
  handler: () => void,
): Unsubscribe {
  if (!target) return noop;
  target.addEventListener(type, handler);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    target.removeEventListener(type, handler);
  };
}

const win = (): Window | undefined =>
  typeof window === "undefined" ? undefined : window;
const doc = (): Document | undefined =>
  typeof document === "undefined" ? undefined : document;

// ------------------------------------------------------------- detection

export function detectWebOperatingSystem(userAgent: string): OperatingSystem {
  if (/android/i.test(userAgent)) return "android";
  if (/iphone|ipad|ipod/i.test(userAgent)) return "ios";
  if (/windows/i.test(userAgent)) return "windows";
  if (/mac os x|macintosh/i.test(userAgent)) return "macos";
  if (/linux|x11/i.test(userAgent)) return "linux";
  return "unknown";
}

export class WebPlatformDetection implements PlatformDetectionPort {
  detect(): PlatformInfo {
    const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
    return { kind: "web", operatingSystem: detectWebOperatingSystem(ua) };
  }
}

// -------------------------------------------------------- secure storage

/**
 * The browser has no protected credential store, so this adapter persists nothing and reports
 * `none` (Requirement 24.6). Callers must refuse to persist credentials at this level.
 */
export class WebSecureStorage implements SecureStoragePort {
  readonly securityLevel: SecurityLevel = "none";

  get(_key: string): Promise<PortResult<string | null>> {
    return Promise.resolve(portUnavailable("unsupported-platform"));
  }
  set(_key: string, _value: string): Promise<PortResult<true>> {
    return Promise.resolve(portUnavailable("unsupported-platform"));
  }
  remove(_key: string): Promise<PortResult<true>> {
    return Promise.resolve(portUnavailable("unsupported-platform"));
  }
}

// -------------------------------------------------------- network status

export class WebNetworkStatus implements NetworkStatusPort {
  get online(): boolean {
    return typeof navigator === "undefined" ? true : navigator.onLine;
  }

  onChange(listener: (online: boolean) => void): Unsubscribe {
    const w = win();
    const offOnline = listen(w, "online", () => listener(true));
    const offOffline = listen(w, "offline", () => listener(false));
    return () => {
      offOnline();
      offOffline();
    };
  }
}

// -------------------------------------------------------- external links

export class WebExternalLinks implements ExternalLinkPort {
  open(url: string): Promise<PortResult<true>> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return Promise.resolve(portUnavailable("disallowed"));
    }
    if (parsed.protocol !== "https:")
      return Promise.resolve(portUnavailable("disallowed"));
    const w = win();
    if (!w) return Promise.resolve(portUnavailable("unsupported-platform"));
    try {
      // With `noopener` window.open returns null by design, so a blocked popup is not detectable.
      w.open(parsed.href, "_blank", "noopener,noreferrer");
      return Promise.resolve(portOk(true as const));
    } catch {
      return Promise.resolve(portUnavailable("failed"));
    }
  }
}

// ---------------------------------------------------------------- camera

export class WebCamera implements CameraPort {
  isAvailable(): Promise<boolean> {
    return Promise.resolve(doc() !== undefined);
  }

  takePhoto(): Promise<PortResult<CapturedPhoto>> {
    return this.choose("environment");
  }

  pickPhoto(): Promise<PortResult<CapturedPhoto>> {
    return this.choose(undefined);
  }

  /** Uses a file input: `capture` asks mobile browsers for the camera, desktop shows a picker. */
  private choose(
    capture: string | undefined,
  ): Promise<PortResult<CapturedPhoto>> {
    const d = doc();
    if (!d) return Promise.resolve(portUnavailable("unsupported-platform"));
    return new Promise((resolve) => {
      const input = d.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      if (capture) input.setAttribute("capture", capture);
      input.addEventListener("change", () => {
        const file = input.files?.[0];
        if (!file || !file.type.startsWith("image/")) {
          resolve(portUnavailable(file ? "disallowed" : "cancelled"));
          return;
        }
        resolve(portOk({ blob: file, contentType: file.type }));
      });
      input.addEventListener("cancel", () =>
        resolve(portUnavailable("cancelled")),
      );
      try {
        input.click();
      } catch {
        resolve(portUnavailable("failed"));
      }
    });
  }
}

// ----------------------------------------------------------- geolocation

function geolocationApi(): Geolocation | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.geolocation;
}

export class WebGeolocation implements GeolocationPort {
  isAvailable(): Promise<boolean> {
    return Promise.resolve(geolocationApi() !== undefined);
  }

  getCurrentPosition(): Promise<PortResult<GeoPosition>> {
    const api = geolocationApi();
    if (!api) return Promise.resolve(portUnavailable("unsupported-platform"));
    return new Promise((resolve) => {
      try {
        api.getCurrentPosition(
          (p) =>
            resolve(
              portOk({
                latitude: p.coords.latitude,
                longitude: p.coords.longitude,
                accuracy: p.coords.accuracy,
                timestamp: p.timestamp,
              }),
            ),
          (e) =>
            resolve(
              portUnavailable(e.code === 1 ? "permission-denied" : "failed"),
            ),
          { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
        );
      } catch {
        resolve(portUnavailable("failed"));
      }
    });
  }
}

// ----------------------------------------------------------- permissions

function mapBrowserState(state: string): PermissionState {
  if (state === "granted") return "granted";
  if (state === "denied") return "denied";
  return "prompt";
}

export class WebPermissions implements PermissionsPort {
  async check(name: PermissionName): Promise<PortResult<PermissionState>> {
    if (name === "notifications" && typeof Notification !== "undefined") {
      return portOk(
        Notification.permission === "default"
          ? "prompt"
          : (Notification.permission as PermissionState),
      );
    }
    const query =
      typeof navigator === "undefined"
        ? undefined
        : navigator.permissions?.query;
    if (!query) return portUnavailable("unsupported-platform");
    try {
      const status = await navigator.permissions.query({
        name: (name === "camera"
          ? "camera"
          : name) as globalThis.PermissionName,
      });
      return portOk(mapBrowserState(status.state));
    } catch {
      return portUnavailable("unsupported-platform");
    }
  }

  async request(name: PermissionName): Promise<PortResult<PermissionState>> {
    try {
      if (name === "notifications") {
        if (typeof Notification === "undefined")
          return portUnavailable("unsupported-platform");
        const result = await Notification.requestPermission();
        return portOk(result === "default" ? "prompt" : result);
      }
      if (name === "geolocation") {
        const position = await new WebGeolocation().getCurrentPosition();
        if (position.status === "ok") return portOk("granted");
        return position.reason === "permission-denied"
          ? portOk("denied")
          : portUnavailable(position.reason);
      }
      const media =
        typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
      if (!media?.getUserMedia) return portUnavailable("unsupported-platform");
      const stream = await media.getUserMedia({ video: true });
      stream.getTracks().forEach((track) => track.stop());
      return portOk("granted");
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        return portOk("denied");
      }
      return portUnavailable("failed");
    }
  }

  openSettings(): Promise<PortResult<true>> {
    // Browsers expose no route to site settings.
    return Promise.resolve(portUnavailable("unsupported-platform"));
  }
}

// ------------------------------------------------------- push readiness

/** Unsupported by default on web (Requirement 24.8). A real implementation replaces it later. */
export class WebPushReadiness implements PushReadinessPort {
  getPermissionState(): Promise<PushPermissionState> {
    return Promise.resolve("unsupported");
  }
  requestPermission(): Promise<PortResult<PushPermissionState>> {
    return Promise.resolve(portUnavailable("unsupported-platform"));
  }
  register(): Promise<PortResult<PushRegistration>> {
    return Promise.resolve(portUnavailable("unsupported-platform"));
  }
  unregister(): Promise<PortResult<true>> {
    return Promise.resolve(portUnavailable("unsupported-platform"));
  }
  onNotificationReceived(
    _listener: (payload: PushNotificationPayload) => void,
  ): Unsubscribe {
    return noop;
  }
}

// ------------------------------------------------------------- lifecycle

export class WebLifecycle implements LifecyclePort {
  onEvent(listener: (event: LifecycleEvent) => void): Unsubscribe {
    const d = doc();
    const offVisibility = listen(d, "visibilitychange", () => {
      const hidden = d?.visibilityState === "hidden";
      listener(hidden ? "background" : "foreground");
      listener(hidden ? "pause" : "resume");
    });
    return offVisibility;
  }

  onBackRequest(listener: () => void): Unsubscribe {
    return listen(win(), "popstate", listener);
  }
}

// ----------------------------------------------------------- window info

export class WebWindowInfo implements WindowInfoPort {
  getInfo(): WindowInfo {
    const w = win();
    return {
      width: w?.innerWidth ?? 0,
      height: w?.innerHeight ?? 0,
      // Browsers apply safe-area insets through CSS env(); no JS value is needed here.
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      chromeInsetTop: 0,
    };
  }

  onChange(listener: (info: WindowInfo) => void): Unsubscribe {
    return listen(win(), "resize", () => listener(this.getInfo()));
  }
}
