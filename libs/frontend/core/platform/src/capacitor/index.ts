/**
 * Capacitor implementation entry point (task 40.4, Requirement 24.2).
 *
 * `selection.ts` reaches this module only through a dynamic `import()` after platform detection
 * reports Capacitor, so none of it lands in the initial web bundle. This is the only file that
 * imports the real `@capacitor/*` packages, and it imports them dynamically too.
 *
 * `secureStorage` uses `@aparajita/capacitor-secure-storage` (OD-F8, task 40.3). `windowInfo`
 * is not provided here and keeps its web adapter until a task supplies it.
 */
import type { PlatformImplementation } from "../selection.ts";
import {
  CapacitorCamera,
  CapacitorExternalLinks,
  CapacitorGeolocation,
  CapacitorLifecycle,
  CapacitorNetworkStatus,
  CapacitorPermissions,
  CapacitorPreferences,
  CapacitorPushReadiness,
  CapacitorSecureStorage,
} from "./capacitor-adapters.ts";
import type {
  CapacitorBridge,
  CapacitorPermissionState,
} from "./capacitor-bridge.ts";

export * from "./capacitor-adapters.ts";
export type * from "./capacitor-bridge.ts";

/** Photo quality (0 to 100) requested from the native camera and gallery. */
const PHOTO_QUALITY = 90;

/** iOS limited access still lets the app use the camera, so it counts as granted. */
function cameraState(state: string): CapacitorPermissionState {
  return state === "limited" ? "granted" : (state as CapacitorPermissionState);
}

/** Builds the bridge over the real plugins. Plugin modules load on demand. */
export async function createCapacitorBridge(): Promise<CapacitorBridge> {
  const [
    { Capacitor },
    { Camera },
    { Geolocation },
    { Network },
    { Preferences },
    { Browser },
    { PushNotifications },
    { App },
    { SecureStorage, KeychainAccess },
  ] = await Promise.all([
    import("@capacitor/core"),
    import("@capacitor/camera"),
    import("@capacitor/geolocation"),
    import("@capacitor/network"),
    import("@capacitor/preferences"),
    import("@capacitor/browser"),
    import("@capacitor/push-notifications"),
    import("@capacitor/app"),
    import("@aparajita/capacitor-secure-storage"),
  ]);

  // iCloud Keychain sync would copy the refresh credential to other devices, and the default
  // accessibility class migrates it through backups. Both are turned off for this app.
  const secureStorageReady = Capacitor.isNativePlatform()
    ? Promise.all([
        SecureStorage.setKeyPrefix("pantryloop_"),
        SecureStorage.setSynchronize(false),
        SecureStorage.setDefaultKeychainAccess(
          KeychainAccess.whenUnlockedThisDeviceOnly,
        ),
      ]).then(
        () => true,
        () => false,
      )
    : Promise.resolve(false);
  const secureStorageConfigured = await secureStorageReady;

  return {
    isPluginAvailable: (name) => Capacitor.isPluginAvailable(name),
    readBlob: async (webPath) => {
      const response = await fetch(webPath);
      if (!response.ok) throw new Error("read failed");
      return response.blob();
    },
    camera: {
      takePhoto: () =>
        Camera.takePhoto({
          quality: PHOTO_QUALITY,
          correctOrientation: true,
          saveToGallery: false,
        }),
      choosePhoto: async () => {
        const { results } = await Camera.chooseFromGallery({
          limit: 1,
          quality: PHOTO_QUALITY,
          correctOrientation: true,
        });
        return results[0];
      },
    },
    geolocation: {
      getCurrentPosition: () =>
        Geolocation.getCurrentPosition({
          enableHighAccuracy: false,
          timeout: 10_000,
          maximumAge: 60_000,
        }),
    },
    network: {
      getStatus: () => Network.getStatus(),
      onStatusChange: (listener) =>
        Network.addListener("networkStatusChange", listener),
    },
    secureStorage: {
      // The plugin's web fallback is `localStorage`, so it counts only on a native platform.
      isAvailable: () =>
        secureStorageConfigured &&
        Capacitor.isNativePlatform() &&
        Capacitor.isPluginAvailable("SecureStorage"),
      get: (key) => SecureStorage.getItem(key),
      set: (key, value) => SecureStorage.setItem(key, value),
      remove: (key) => SecureStorage.removeItem(key),
    },
    preferences: {
      get: async (key) => (await Preferences.get({ key })).value,
      set: (key, value) => Preferences.set({ key, value }),
      remove: (key) => Preferences.remove({ key }),
    },
    browser: {
      open: (url) => Browser.open({ url }),
    },
    // No native plugin that opens the application settings screen is installed, so
    // `openSettings` is omitted and the adapter reports `unsupported-platform`.
    permissions: {
      check: async (name) => {
        switch (name) {
          case "camera":
            return cameraState((await Camera.checkPermissions()).camera);
          case "geolocation":
            return (await Geolocation.checkPermissions()).location;
          default:
            return (await PushNotifications.checkPermissions()).receive;
        }
      },
      request: async (name) => {
        switch (name) {
          case "camera":
            return cameraState(
              (await Camera.requestPermissions({ permissions: ["camera"] }))
                .camera,
            );
          case "geolocation":
            return (
              await Geolocation.requestPermissions({
                permissions: ["location"],
              })
            ).location;
          default:
            return (await PushNotifications.requestPermissions()).receive;
        }
      },
    },
    push: {
      checkPermissions: async () =>
        (await PushNotifications.checkPermissions()).receive,
      requestPermissions: async () =>
        (await PushNotifications.requestPermissions()).receive,
      register: () => PushNotifications.register(),
      unregister: () => PushNotifications.unregister(),
      onRegistration: (listener) =>
        PushNotifications.addListener("registration", (t) => listener(t.value)),
      onRegistrationError: (listener) =>
        PushNotifications.addListener("registrationError", () => listener()),
      onNotification: async (listener) => {
        const received = await PushNotifications.addListener(
          "pushNotificationReceived",
          (n) => listener(n.data),
        );
        const tapped = await PushNotifications.addListener(
          "pushNotificationActionPerformed",
          (a) => listener(a.notification.data),
        );
        return {
          remove: async () => {
            await Promise.all([received.remove(), tapped.remove()]);
          },
        };
      },
    },
    app: {
      onStateChange: (listener) =>
        App.addListener("appStateChange", (s) => listener(s.isActive)),
      onBackButton: (listener) =>
        App.addListener("backButton", () => listener()),
    },
  };
}

/** Builds every Capacitor adapter over a bridge. Tests pass a fake bridge. */
export function createCapacitorImplementation(
  bridge: CapacitorBridge,
): PlatformImplementation {
  return {
    secureStorage: new CapacitorSecureStorage(bridge),
    preferences: new CapacitorPreferences(bridge),
    camera: new CapacitorCamera(bridge),
    geolocation: new CapacitorGeolocation(bridge),
    networkStatus: new CapacitorNetworkStatus(bridge),
    permissions: new CapacitorPermissions(bridge),
    externalLinks: new CapacitorExternalLinks(bridge),
    pushReadiness: new CapacitorPushReadiness(bridge),
    lifecycle: new CapacitorLifecycle(bridge),
  };
}

/** The loader `selection.ts` calls after detecting Capacitor. */
export async function loadCapacitorImplementation(): Promise<PlatformImplementation> {
  return createCapacitorImplementation(await createCapacitorBridge());
}
