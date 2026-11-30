import { InjectionToken } from "@angular/core";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";

/**
 * The validated Runtime_Config (Requirement 4.1). Provided only after the Config_Loader has
 * validated `config.json`, so a consumer never sees an unvalidated value. It holds public
 * settings only; it never holds a secret (Requirement 4.7).
 */
export const RUNTIME_CONFIG = new InjectionToken<RuntimeConfig>(
  "RUNTIME_CONFIG",
);
