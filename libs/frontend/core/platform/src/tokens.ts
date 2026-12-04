import { InjectionToken } from "@angular/core";
import type {
  CameraPort,
  ExternalLinkPort,
  GeolocationPort,
  LifecyclePort,
  NetworkStatusPort,
  PermissionsPort,
  PlatformDetectionPort,
  PreferencesPort,
  PushReadinessPort,
  SecureStoragePort,
  WindowInfoPort,
} from "./ports.ts";

/** Injection tokens for every Platform_Port (Requirement 24.1). */
export const PLATFORM_DETECTION = new InjectionToken<PlatformDetectionPort>(
  "PLATFORM_DETECTION",
);
export const SECURE_STORAGE = new InjectionToken<SecureStoragePort>(
  "SECURE_STORAGE",
);
export const PREFERENCES = new InjectionToken<PreferencesPort>("PREFERENCES");
export const CAMERA = new InjectionToken<CameraPort>("CAMERA");
export const GEOLOCATION = new InjectionToken<GeolocationPort>("GEOLOCATION");
export const NETWORK_STATUS = new InjectionToken<NetworkStatusPort>(
  "NETWORK_STATUS",
);
export const PERMISSIONS = new InjectionToken<PermissionsPort>("PERMISSIONS");
export const EXTERNAL_LINKS = new InjectionToken<ExternalLinkPort>(
  "EXTERNAL_LINKS",
);
export const PUSH_READINESS = new InjectionToken<PushReadinessPort>(
  "PUSH_READINESS",
);
export const LIFECYCLE = new InjectionToken<LifecyclePort>("LIFECYCLE");
export const WINDOW_INFO = new InjectionToken<WindowInfoPort>("WINDOW_INFO");
