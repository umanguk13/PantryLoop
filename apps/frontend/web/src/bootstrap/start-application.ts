import type { ApplicationConfig, Type } from "@angular/core";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import { renderConfigErrorPage } from "./config-error-page.ts";
import { loadRuntimeConfig, type ConfigLoadResult } from "./config-loader.ts";

export interface StartDependencies {
  readonly loadConfig?: () => Promise<ConfigLoadResult>;
  readonly bootstrap: (
    root: Type<unknown>,
    config: ApplicationConfig,
  ) => Promise<unknown>;
  readonly createConfig: (runtimeConfig: RuntimeConfig) => ApplicationConfig;
  readonly root: Type<unknown>;
  readonly renderError?: () => void;
}

/**
 * Loads Runtime_Config, then bootstraps the Shell only on success (Requirements 4.1, 4.2).
 * On any failure it renders the fixed error page and never calls `bootstrap`.
 * Returns true when the application was bootstrapped.
 */
export async function startApplication(
  deps: StartDependencies,
): Promise<boolean> {
  const result = await (deps.loadConfig ?? loadRuntimeConfig)();
  if (!result.ok) {
    (deps.renderError ?? (() => renderConfigErrorPage(document)))();
    return false;
  }
  try {
    await deps.bootstrap(deps.root, deps.createConfig(result.config));
    return true;
  } catch (error: unknown) {
    // Start-up failed after config validation. The error carries no configuration values.
    console.error("PantryLoop failed to start.", error);
    return false;
  }
}
