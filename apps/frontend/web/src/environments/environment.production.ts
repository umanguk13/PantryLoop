import type { BuildEnvironment } from "./environment.model.ts";

/** Web production profile: the only profile with the Service_Worker enabled (Requirement 4.9). */
export const environment: BuildEnvironment = {
  production: true,
  serviceWorkerEnabled: true,
  devToolsEnabled: false,
  platformTarget: "web",
};
