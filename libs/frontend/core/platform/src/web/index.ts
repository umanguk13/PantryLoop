import { WebPreferences } from "./web-preferences.ts";
import {
  WebCamera,
  WebExternalLinks,
  WebGeolocation,
  WebLifecycle,
  WebNetworkStatus,
  WebPermissions,
  WebPlatformDetection,
  WebPushReadiness,
  WebSecureStorage,
  WebWindowInfo,
} from "./web-adapters.ts";

export * from "./web-adapters.ts";
export * from "./web-preferences.ts";

/** One instance of the web adapter for every Platform_Port. */
export function createWebPlatformAdapters() {
  return {
    platformDetection: new WebPlatformDetection(),
    secureStorage: new WebSecureStorage(),
    preferences: new WebPreferences(),
    camera: new WebCamera(),
    geolocation: new WebGeolocation(),
    networkStatus: new WebNetworkStatus(),
    permissions: new WebPermissions(),
    externalLinks: new WebExternalLinks(),
    pushReadiness: new WebPushReadiness(),
    lifecycle: new WebLifecycle(),
    windowInfo: new WebWindowInfo(),
  };
}
