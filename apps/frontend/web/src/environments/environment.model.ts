/**
 * Build-time environment (Requirement 4.4). Only non-deployment flags belong here. Deployment
 * values (API base URL, environment name, locales, time zone, feature flags) come from the
 * runtime `config.json` (Requirement 4.3). A test fails if a URL-like key is added.
 */
export type PlatformTarget = "web" | "capacitor" | "electron";

export interface BuildEnvironment {
  readonly production: boolean;
  /** Service_Worker registration is allowed (web production only; task 31.2 registers it). */
  readonly serviceWorkerEnabled: boolean;
  /** Developer tools and mock providers are loaded (development only). */
  readonly devToolsEnabled: boolean;
  readonly platformTarget: PlatformTarget;
}
