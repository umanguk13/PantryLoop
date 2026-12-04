import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Capacitor wrapper configuration (PL-001 task 40.1, Requirements 25.1, 25.3).
 *
 * The app loads the bundled web build only. There is deliberately no `server.url` in this
 * committed file, so no profile can point the WebView at a remote or dev server. Live-reload
 * must be done with a local, uncommitted override and never committed.
 *
 * Renderer origins (confirm against Gateway CORS_ALLOWED_ORIGINS, OD-F9):
 *   Android: https://app.pantryloop.invalid   (androidScheme https)
 *   iOS:     capacitor://app.pantryloop.invalid (iosScheme capacitor)
 * The `.invalid` TLD (RFC 2606) never resolves, so the hostname is not generic ("localhost")
 * and cannot collide with a real site.
 *
 * This file must not import Angular or anything from libs/frontend.
 */
export const RENDERER_HOSTNAME = "app.pantryloop.invalid";

const config: CapacitorConfig = {
  appId: "in.pantryloop.app",
  appName: "PantryLoop",
  // Output of `nx run web:build:production-native` (see PL-001 task 34 to 36).
  webDir: "../../../dist/apps/frontend/web/browser",
  server: {
    hostname: RENDERER_HOSTNAME,
    androidScheme: "https",
    iosScheme: "capacitor",
    cleartext: false,
    // Empty: API calls are fetch/XHR to the Gateway origin (CORS applies) and need no
    // navigation allowance. Add the Gateway origin here only if a navigation is required.
    allowNavigation: [],
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
