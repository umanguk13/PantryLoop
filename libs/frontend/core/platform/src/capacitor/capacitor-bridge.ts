/**
 * The narrow surface of the Capacitor plugins the adapters use (task 40.4).
 *
 * The adapters depend on this interface, not on `@capacitor/*`, so the contract suite can run them
 * against fakes. Only `index.ts` in this folder imports the real plugins and builds a bridge.
 */

/** Removes a native listener. */
export interface CapacitorListenerHandle {
  remove(): Promise<void>;
}

export interface CapacitorMedia {
  /** URL the WebView can fetch, such as `https://app.pantryloop.invalid/_capacitor_file_/...`. */
  readonly webPath?: string;
}

export type CapacitorPermissionState =
  "prompt" | "prompt-with-rationale" | "granted" | "denied";

export type CapacitorPermissionName =
  "camera" | "geolocation" | "notifications";

export interface CapacitorPosition {
  readonly coords: {
    readonly latitude: number;
    readonly longitude: number;
    readonly accuracy: number;
  };
  readonly timestamp: number;
}

export interface CapacitorBridge {
  isPluginAvailable(
    name: "Camera" | "Geolocation" | "PushNotifications",
  ): boolean;
  /** Fetches a `webPath` as a Blob. Rejects on a non-2xx response. */
  readBlob(webPath: string): Promise<Blob>;

  camera: {
    takePhoto(): Promise<CapacitorMedia | undefined>;
    choosePhoto(): Promise<CapacitorMedia | undefined>;
  };
  geolocation: {
    getCurrentPosition(): Promise<CapacitorPosition>;
  };
  network: {
    getStatus(): Promise<{ readonly connected: boolean }>;
    onStatusChange(
      listener: (status: { readonly connected: boolean }) => void,
    ): Promise<CapacitorListenerHandle>;
  };
  /**
   * Keychain (iOS) and Keystore (Android) storage. `isAvailable` is true only on a native
   * platform with the native plugin present: the plugin's web fallback uses `localStorage`
   * and must never be reached. Values are plain strings, so no JSON or date conversion applies.
   */
  secureStorage: {
    isAvailable(): boolean;
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
  };
  preferences: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
  };
  browser: {
    open(url: string): Promise<void>;
  };
  /**
   * Runtime permissions for the camera, location and notifications (task 40.5). `openSettings`
   * is absent when no native plugin can open the application settings screen.
   */
  permissions: {
    check(name: CapacitorPermissionName): Promise<CapacitorPermissionState>;
    request(name: CapacitorPermissionName): Promise<CapacitorPermissionState>;
    readonly openSettings?: (() => Promise<void>) | undefined;
  };
  push: {
    checkPermissions(): Promise<CapacitorPermissionState>;
    requestPermissions(): Promise<CapacitorPermissionState>;
    register(): Promise<void>;
    unregister(): Promise<void>;
    onRegistration(
      listener: (token: string) => void,
    ): Promise<CapacitorListenerHandle>;
    onRegistrationError(listener: () => void): Promise<CapacitorListenerHandle>;
    /** Receives the data map only. Titles and bodies never leave the bridge. */
    onNotification(
      listener: (data: unknown) => void,
    ): Promise<CapacitorListenerHandle>;
  };
  app: {
    onStateChange(
      listener: (isActive: boolean) => void,
    ): Promise<CapacitorListenerHandle>;
    onBackButton(listener: () => void): Promise<CapacitorListenerHandle>;
  };
}
