import type { Routes } from "@angular/router";
import { authGuard, guestGuard } from "@pantryloop/frontend/core/auth";
import {
  NotFoundPageComponent,
  registerFeatureRoutes,
  shellBaseRoutes,
  type FeatureRouteConfig,
} from "@pantryloop/frontend/core/layout";
// No `.ts` extension: `fileReplacements` swaps this module in production builds (see main.ts).
import { developmentRoutes } from "../dev/dev-routes";
import { ShellLayoutComponent } from "./shell-layout.component.ts";
import { APP_FEATURE_GUARDS } from "./routes/feature-guards.ts";
import { APP_FEATURE_ROUTES } from "./routes/feature-registry.ts";

/** Route paths the auth guards redirect to. `AUTH_ROUTES` in `app.config.ts` is built from these. */
export const LOGIN_PATH = "login";
export const FORBIDDEN_PATH = "forbidden";

export interface AppRoutesOptions {
  readonly features?: readonly FeatureRouteConfig[];
  /** Routes that exist only in development builds. Defaults to `developmentRoutes()`. */
  readonly development?: Routes;
}

/**
 * Root route table (Requirements 6.1, 6.4, 6.8, 35.2):
 *
 * ```
 * ''  ShellLayoutComponent                  top-level layout route, renders the Shell
 *   login                                   guestGuard, lazy sign-in form
 *   gallery                                 development builds only (empty in production)
 *   ''  authGuard (canActivate + child)     the authenticated area
 *     ''                                    home
 *     forbidden                             shared forbidden state
 *     <feature>...                          lazy, canMatch guards from core/auth
 *   **                                      not-found
 * ```
 *
 * Sign-in sits inside the Shell frame so the language selector and skip link stay available to
 * signed-out users. The not-found route is outside the guarded branch: an unknown URL looks the
 * same to everyone, so it cannot reveal whether a restricted resource exists (Requirement 6.4).
 *
 * No route reads or writes a query parameter, fragment or history state. The guards redirect with
 * a bare URL tree and keep the return route in memory only (Requirement 6.8).
 *
 * i18n-used: shell.loginTitle, ui.state.forbidden.title
 */
export function createAppRoutes(options: AppRoutesOptions = {}): Routes {
  const features = registerFeatureRoutes(
    options.features ?? APP_FEATURE_ROUTES,
    { guards: APP_FEATURE_GUARDS },
  );
  // Home plus the feature routes. The base table's own `**` is dropped: not-found lives outside
  // the guarded branch.
  const homeAndFeatures = shellBaseRoutes(features).filter(
    (route) => route.path !== "**",
  );
  return [
    {
      path: "",
      component: ShellLayoutComponent,
      children: [
        {
          path: LOGIN_PATH,
          canActivate: [guestGuard],
          loadComponent: () =>
            import("./routes/login-page.component.ts").then(
              (m) => m.LoginPageComponent,
            ),
          data: { titleKey: "shell.loginTitle" },
        },
        ...(options.development ?? developmentRoutes()),
        {
          path: "",
          canActivate: [authGuard],
          canActivateChild: [authGuard],
          children: [
            {
              path: FORBIDDEN_PATH,
              loadComponent: () =>
                import("./routes/forbidden-page.component.ts").then(
                  (m) => m.ForbiddenPageComponent,
                ),
              data: { titleKey: "ui.state.forbidden.title" },
            },
            ...homeAndFeatures,
          ],
        },
        {
          path: "**",
          component: NotFoundPageComponent,
          data: { titleKey: "shell.notFoundTitle" },
        },
      ],
    },
  ];
}
