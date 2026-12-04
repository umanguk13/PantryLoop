import type { BuildEnvironment } from "./environment.model.ts";

/** Development profile. Replaced by `environment.production*.ts` through `fileReplacements`. */
export const environment: BuildEnvironment = {
  production: false,
  serviceWorkerEnabled: false,
  devToolsEnabled: true,
  platformTarget: "web",
};
