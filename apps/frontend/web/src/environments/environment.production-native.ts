import type { BuildEnvironment } from "./environment.model.ts";

/**
 * Production profile for native shells: no Service_Worker. `platformTarget` is `capacitor` for
 * now; `production-capacitor` and `production-electron` (PL-001 tasks 34 to 36) replace this
 * profile and set their own target.
 */
export const environment: BuildEnvironment = {
  production: true,
  serviceWorkerEnabled: false,
  devToolsEnabled: false,
  platformTarget: "capacitor",
};
