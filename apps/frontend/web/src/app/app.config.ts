import {
  inject,
  isDevMode,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
  type ApplicationConfig,
} from "@angular/core";
import {
  provideRouter,
  withComponentInputBinding,
  withNavigationErrorHandler,
} from "@angular/router";
import { provideServiceWorker } from "@angular/service-worker";
import { TranslocoService } from "@jsverse/transloco";
import { API_RUNTIME_CONFIG } from "@pantryloop/frontend/core/api";
import {
  FormatService,
  createFormatService,
  provideI18n,
} from "@pantryloop/frontend/core/i18n";
import { provideFeatureRoutes } from "@pantryloop/frontend/core/layout";
import { providePlatformAdapters } from "@pantryloop/frontend/core/platform";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import { FORM_TRANSLATE } from "@pantryloop/frontend/shared/forms";
import { UI_TRANSLATE } from "@pantryloop/frontend/shared/ui";
import { RUNTIME_CONFIG } from "../bootstrap/runtime-config.token.ts";
// No `.ts` extension: `fileReplacements` swaps this module per profile (see main.ts).
import { environment } from "../environments/environment";
import { provideAppAuth } from "./auth/provide-app-auth.ts";
import { FORBIDDEN_PATH, LOGIN_PATH, createAppRoutes } from "./app.routes.ts";
import {
  handleNavigationError,
  provideGlobalErrorHandling,
} from "./errors/global-error-handler.ts";
import { APP_FEATURE_ROUTES } from "./routes/feature-registry.ts";

export function createAppConfig(
  runtimeConfig: RuntimeConfig,
): ApplicationConfig {
  return {
    providers: [
      provideZonelessChangeDetection(),
      { provide: RUNTIME_CONFIG, useValue: runtimeConfig },
      {
        provide: API_RUNTIME_CONFIG,
        useValue: { apiBaseUrl: runtimeConfig.apiBaseUrl },
      },
      {
        provide: FormatService,
        useValue: createFormatService({
          defaultTimeZone: runtimeConfig.defaultTimeZone,
        }),
      },
      provideBrowserGlobalErrorListeners(),
      ...provideGlobalErrorHandling(),
      provideRouter(
        createAppRoutes(),
        withComponentInputBinding(),
        withNavigationErrorHandler(handleNavigationError),
      ),
      provideFeatureRoutes(...APP_FEATURE_ROUTES),
      provideI18n({
        defaultLocale: runtimeConfig.defaultLocale,
        production: !isDevMode(),
        pseudoLocale: isDevMode(),
      }),
      {
        // shared/ui may not import core/i18n, so the app gives it the translate function.
        // Keys carry their catalog scope, for example `ui.state.forbidden.title`.
        provide: UI_TRANSLATE,
        useFactory: () => {
          const transloco = inject(TranslocoService);
          return (key: string): string => transloco.translate(key);
        },
      },
      {
        // shared/forms may not import core/i18n either. Keys carry their catalog scope.
        provide: FORM_TRANSLATE,
        useFactory: () => {
          const transloco = inject(TranslocoService);
          return (key: string): string => transloco.translate(key);
        },
      },
      // Registered only where the build environment enables it: web production (Requirement 22.2).
      // The native production profile sets `serviceWorkerEnabled: false`. The worker file comes
      // from the build `serviceWorker` option, which task 32.1 adds with `ngsw-config.json`.
      provideServiceWorker("ngsw-worker.js", {
        enabled: environment.serviceWorkerEnabled,
        registrationStrategy: "registerWhenStable:30000",
      }),
      providePlatformAdapters(),
      ...provideAppAuth({ login: LOGIN_PATH, forbidden: FORBIDDEN_PATH }),
    ],
  };
}
