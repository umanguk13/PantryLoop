// Desktop_Main window security baseline (PL-001 Requirement 26.1).
// Pure data, no `electron` import, so the baseline can be unit-tested without Electron.

/** Origin the Web_App is served from inside Electron (OD-F9). The protocol handler is task 36.2. */
export const APP_ORIGIN = "app://pantryloop";

export interface SecureWebPreferences {
  readonly contextIsolation: true;
  readonly nodeIntegration: false;
  readonly sandbox: true;
  readonly webSecurity: true;
  readonly allowRunningInsecureContent: false;
  readonly webviewTag: false;
  readonly nodeIntegrationInWorker: false;
  readonly preload?: string;
}

export interface MainWindowOptions {
  readonly width: number;
  readonly height: number;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly show: boolean;
  readonly webPreferences: SecureWebPreferences;
}

/**
 * The seven mandatory flags. Frozen so no caller can weaken them at runtime.
 * `preload` is the only optional addition and is added by `buildMainWindowOptions`.
 */
export const SECURE_WEB_PREFERENCES: SecureWebPreferences = Object.freeze({
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  nodeIntegrationInWorker: false,
});

/**
 * Builds the options for every window Desktop_Main creates. The security flags are fixed and
 * cannot be overridden by the caller; only the preload script path is configurable.
 */
export function buildMainWindowOptions(
  preloadPath?: string,
): MainWindowOptions {
  return {
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    show: false,
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      ...(preloadPath === undefined ? {} : { preload: preloadPath }),
    },
  };
}
