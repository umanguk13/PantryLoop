import {
  InjectionToken,
  inject,
  provideAppInitializer,
  type EnvironmentProviders,
  type Provider,
} from "@angular/core";
import {
  selectPlatformAdapters,
  type PlatformAdapters,
  type PlatformEnvironment,
  type PlatformLoaders,
} from "./selection.ts";
import {
  CAMERA,
  EXTERNAL_LINKS,
  GEOLOCATION,
  LIFECYCLE,
  NETWORK_STATUS,
  PERMISSIONS,
  PLATFORM_DETECTION,
  PREFERENCES,
  PUSH_READINESS,
  SECURE_STORAGE,
  WINDOW_INFO,
} from "./tokens.ts";

/** Holds the selected adapters once the app initializer has resolved them. */
class PlatformAdapterHolder {
  adapters: PlatformAdapters | undefined;
}

const ADAPTER_HOLDER = new InjectionToken<PlatformAdapterHolder>(
  "PLATFORM_ADAPTER_HOLDER",
  {
    providedIn: "root",
    factory: () => new PlatformAdapterHolder(),
  },
);

function adaptersOf(): PlatformAdapters {
  const adapters = inject(ADAPTER_HOLDER).adapters;
  if (!adapters) {
    throw new Error(
      "Platform adapters requested before initialization completed.",
    );
  }
  return adapters;
}

export interface PlatformProviderOptions {
  readonly env?: PlatformEnvironment;
  readonly loaders?: PlatformLoaders;
}

/**
 * Wires every Platform_Port token. An app initializer selects the implementation
 * (web by default, Capacitor or Electron by dynamic import) before the application
 * starts, so injecting a port is synchronous afterwards (Requirements 24.2, 24.3).
 */
export function providePlatformAdapters(
  options: PlatformProviderOptions = {},
): (Provider | EnvironmentProviders)[] {
  return [
    provideAppInitializer(async () => {
      inject(ADAPTER_HOLDER).adapters = await selectPlatformAdapters(options);
    }),
    {
      provide: PLATFORM_DETECTION,
      useFactory: () => adaptersOf().platformDetection,
    },
    { provide: SECURE_STORAGE, useFactory: () => adaptersOf().secureStorage },
    { provide: PREFERENCES, useFactory: () => adaptersOf().preferences },
    { provide: CAMERA, useFactory: () => adaptersOf().camera },
    { provide: GEOLOCATION, useFactory: () => adaptersOf().geolocation },
    { provide: NETWORK_STATUS, useFactory: () => adaptersOf().networkStatus },
    { provide: PERMISSIONS, useFactory: () => adaptersOf().permissions },
    { provide: EXTERNAL_LINKS, useFactory: () => adaptersOf().externalLinks },
    { provide: PUSH_READINESS, useFactory: () => adaptersOf().pushReadiness },
    { provide: LIFECYCLE, useFactory: () => adaptersOf().lifecycle },
    { provide: WINDOW_INFO, useFactory: () => adaptersOf().windowInfo },
  ];
}
