import type {
  CameraPort,
  ExternalLinkPort,
  GeolocationPort,
  LifecyclePort,
  NetworkStatusPort,
  PermissionsPort,
  PlatformDetectionPort,
  PlatformInfo,
  PlatformKind,
  PreferencesPort,
  PushReadinessPort,
  SecureStoragePort,
  WindowInfoPort,
} from "./ports.ts";
import {
  createWebPlatformAdapters,
  detectWebOperatingSystem,
} from "./web/index.ts";

/** One implementation of every Platform_Port. */
export interface PlatformAdapters {
  readonly platformDetection: PlatformDetectionPort;
  readonly secureStorage: SecureStoragePort;
  readonly preferences: PreferencesPort;
  readonly camera: CameraPort;
  readonly geolocation: GeolocationPort;
  readonly networkStatus: NetworkStatusPort;
  readonly permissions: PermissionsPort;
  readonly externalLinks: ExternalLinkPort;
  readonly pushReadiness: PushReadinessPort;
  readonly lifecycle: LifecyclePort;
  readonly windowInfo: WindowInfoPort;
}

/**
 * What a native implementation module provides. Ports it omits keep the web
 * implementation, so a platform can be filled in port by port.
 */
export type PlatformImplementation = Partial<
  Omit<PlatformAdapters, "platformDetection">
>;

/**
 * Loads a native implementation. Resolves `undefined` when the implementation is not
 * present. Each loader is the only place that dynamically imports its platform code, so
 * Capacitor and Electron code never lands in the initial web bundle (Requirement 24.2).
 */
export type PlatformLoader = () => Promise<PlatformImplementation | undefined>;

export type NativePlatformKind = Exclude<PlatformKind, "web">;
export type PlatformLoaders = Readonly<
  Record<NativePlatformKind, PlatformLoader>
>;

/**
 * Default seams. Capacitor is loaded by dynamic import (task 40.4). The Electron implementation
 * replaces its seam with a `() => import("./electron/index.ts")` style loader. Until then that
 * implementation is absent and the web adapters are used.
 */
export const DEFAULT_PLATFORM_LOADERS: PlatformLoaders = {
  capacitor: async () => {
    const { loadCapacitorImplementation } =
      await import("./capacitor/index.ts");
    return loadCapacitorImplementation();
  },
  electron: () => Promise.resolve(undefined),
};

/** Name under which the Electron preload exposes its `Bridge` (Requirement 27.1). */
export const DESKTOP_BRIDGE_GLOBAL = "pantryloopDesktop";

/** Environment inspected for detection. Injectable so tests need no real globals. */
export interface PlatformEnvironment {
  readonly capacitorIsNative: () => boolean;
  readonly hasDesktopBridge: () => boolean;
  readonly userAgent: () => string;
}

export function browserPlatformEnvironment(): PlatformEnvironment {
  const g = globalThis as Record<string, unknown>;
  return {
    capacitorIsNative: () => {
      const cap = g["Capacitor"] as
        { isNativePlatform?: () => boolean } | undefined;
      try {
        return cap?.isNativePlatform?.() === true;
      } catch {
        return false;
      }
    },
    hasDesktopBridge: () =>
      typeof g[DESKTOP_BRIDGE_GLOBAL] === "object" &&
      g[DESKTOP_BRIDGE_GLOBAL] !== null,
    userAgent: () =>
      typeof navigator === "undefined" ? "" : navigator.userAgent,
  };
}

/** Which platform the code is running on. Web unless a native marker is present. */
export function detectPlatformKind(
  env: PlatformEnvironment = browserPlatformEnvironment(),
): PlatformKind {
  if (env.hasDesktopBridge()) return "electron";
  if (env.capacitorIsNative()) return "capacitor";
  return "web";
}

/**
 * Builds the adapters for the running platform. Web is the default. A native
 * implementation is imported only when running on that platform, and any absent or
 * failing implementation falls back to web.
 */
export async function selectPlatformAdapters(
  options: {
    readonly env?: PlatformEnvironment;
    readonly loaders?: PlatformLoaders;
  } = {},
): Promise<PlatformAdapters> {
  const env = options.env ?? browserPlatformEnvironment();
  const loaders = options.loaders ?? DEFAULT_PLATFORM_LOADERS;
  const web = createWebPlatformAdapters();
  const detected = detectPlatformKind(env);

  let implementation: PlatformImplementation | undefined;
  if (detected !== "web") {
    try {
      implementation = await loaders[detected]();
    } catch {
      implementation = undefined;
    }
  }

  const kind: PlatformKind = implementation ? detected : "web";
  const info: PlatformInfo = {
    kind,
    operatingSystem: detectWebOperatingSystem(env.userAgent()),
  };
  const platformDetection: PlatformDetectionPort = { detect: () => info };

  return { ...web, ...implementation, platformDetection };
}
