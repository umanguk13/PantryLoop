/**
 * In-memory fake of the Capacitor bridge for tests. Records listeners so a test can emit native
 * events, and lets a test make any call fail.
 */
import type {
  CapacitorBridge,
  CapacitorListenerHandle,
  CapacitorMedia,
  CapacitorPermissionName,
  CapacitorPermissionState,
  CapacitorPosition,
} from "../capacitor/capacitor-bridge.ts";

type Listener<T> = (value: T) => void;

class Emitter<T> {
  readonly listeners = new Set<Listener<T>>();
  removed = 0;

  add(listener: Listener<T>): Promise<CapacitorListenerHandle> {
    this.listeners.add(listener);
    return Promise.resolve({
      remove: () => {
        this.listeners.delete(listener);
        this.removed += 1;
        return Promise.resolve();
      },
    });
  }

  emit(value: T): void {
    for (const l of [...this.listeners]) l(value);
  }
}

export interface FakeBridgeState {
  available: Set<string>;
  failWith: Error | undefined;
  media: CapacitorMedia | undefined;
  blob: Blob;
  position: CapacitorPosition;
  connected: boolean;
  pushState: CapacitorPermissionState;
  /** Current native state per permission. */
  permissions: Record<CapacitorPermissionName, CapacitorPermissionState>;
  /** What the OS prompt resolves to when the state is still promptable. */
  permissionOutcome: Record<CapacitorPermissionName, CapacitorPermissionState>;
  permissionRequests: CapacitorPermissionName[];
  settingsAvailable: boolean;
  settingsOpened: number;
  pushToken: string | undefined;
  pushRegisterFails: boolean;
  opened: string[];
  prefs: Map<string, string>;
  /** Whether the native secure-storage plugin is present on a native platform. */
  secureAvailable: boolean;
  secure: Map<string, string>;
}

export interface FakeBridge {
  readonly bridge: CapacitorBridge;
  readonly state: FakeBridgeState;
  readonly network: Emitter<{ connected: boolean }>;
  readonly registration: Emitter<string>;
  readonly registrationError: Emitter<undefined>;
  readonly notification: Emitter<unknown>;
  readonly appState: Emitter<boolean>;
  readonly back: Emitter<undefined>;
}

export function createFakeCapacitorBridge(): FakeBridge {
  const state: FakeBridgeState = {
    available: new Set(["Camera", "Geolocation", "PushNotifications"]),
    failWith: undefined,
    media: { webPath: "https://app.pantryloop.invalid/photo.jpg" },
    blob: new Blob(["x"], { type: "image/jpeg" }),
    position: {
      coords: { latitude: 23.0225, longitude: 72.5714, accuracy: 25 },
      timestamp: 1_700_000_000_000,
    },
    connected: true,
    pushState: "prompt",
    permissions: {
      camera: "prompt",
      geolocation: "prompt",
      notifications: "prompt",
    },
    permissionOutcome: {
      camera: "granted",
      geolocation: "granted",
      notifications: "granted",
    },
    permissionRequests: [],
    settingsAvailable: true,
    settingsOpened: 0,
    pushToken: "fake-token",
    pushRegisterFails: false,
    opened: [],
    prefs: new Map(),
    secureAvailable: true,
    secure: new Map(),
  };
  const network = new Emitter<{ connected: boolean }>();
  const registration = new Emitter<string>();
  const registrationError = new Emitter<undefined>();
  const notification = new Emitter<unknown>();
  const appState = new Emitter<boolean>();
  const back = new Emitter<undefined>();

  const guard = <T>(value: () => T): Promise<T> => {
    if (state.failWith) return Promise.reject(state.failWith);
    return Promise.resolve(value());
  };

  const bridge: CapacitorBridge = {
    isPluginAvailable: (name) => state.available.has(name),
    readBlob: () => guard(() => state.blob),
    camera: {
      takePhoto: () => guard(() => state.media),
      choosePhoto: () => guard(() => state.media),
    },
    geolocation: { getCurrentPosition: () => guard(() => state.position) },
    network: {
      getStatus: () => guard(() => ({ connected: state.connected })),
      onStatusChange: (l) => network.add(l),
    },
    secureStorage: {
      isAvailable: () => state.secureAvailable,
      get: (key) => guard(() => state.secure.get(key) ?? null),
      set: (key, value) =>
        guard(() => {
          state.secure.set(key, value);
        }),
      remove: (key) =>
        guard(() => {
          state.secure.delete(key);
        }),
    },
    preferences: {
      get: (key) => guard(() => state.prefs.get(key) ?? null),
      set: (key, value) =>
        guard(() => {
          state.prefs.set(key, value);
        }),
      remove: (key) =>
        guard(() => {
          state.prefs.delete(key);
        }),
    },
    browser: {
      open: (url) =>
        guard(() => {
          state.opened.push(url);
        }),
    },
    permissions: {
      check: (name) => guard(() => state.permissions[name]),
      request: (name) =>
        guard(() => {
          state.permissionRequests.push(name);
          const outcome = state.permissionOutcome[name];
          if (
            state.permissions[name] === "prompt" ||
            state.permissions[name] === "prompt-with-rationale"
          ) {
            state.permissions[name] = outcome;
          }
          return state.permissions[name];
        }),
      // A getter, so a test can toggle `settingsAvailable` after the bridge is built.
      get openSettings() {
        return state.settingsAvailable
          ? () =>
              guard(() => {
                state.settingsOpened += 1;
              })
          : undefined;
      },
    },
    push: {
      checkPermissions: () => guard(() => state.pushState),
      requestPermissions: () =>
        guard(() => {
          if (state.pushState === "prompt") state.pushState = "granted";
          return state.pushState;
        }),
      register: () =>
        guard(() => {
          if (state.pushRegisterFails) throw new Error("register failed");
          if (state.pushToken !== undefined) {
            const token = state.pushToken;
            queueMicrotask(() => registration.emit(token));
          }
        }),
      unregister: () => guard(() => undefined),
      onRegistration: (l) => registration.add(l),
      onRegistrationError: (l) => registrationError.add(() => l()),
      onNotification: (l) => notification.add(l),
    },
    app: {
      onStateChange: (l) => appState.add(l),
      onBackButton: (l) => back.add(() => l()),
    },
  };

  return {
    bridge,
    state,
    network,
    registration,
    registrationError,
    notification,
    appState,
    back,
  };
}
