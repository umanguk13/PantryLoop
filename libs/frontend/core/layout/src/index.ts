export {
  FEATURE_ROUTES,
  createTitleResolver,
  featureRouteData,
  injectFeatureRoutes,
  isRestricted,
  provideFeatureRoutes,
  registerFeatureRoutes,
  sortFeatureRoutes,
  validateFeatureRouteConfigs,
} from "./feature-route-config.ts";
export { ActiveOrganizationSwitcherComponent } from "./active-organization-switcher.component.ts";
export {
  OFFLINE_BANNER_KEY,
  OfflineBannerComponent,
} from "./offline-banner.component.ts";
export { ConnectivityService } from "./connectivity.service.ts";
export {
  DisableWhenOfflineDirective,
  OFFLINE_ACTION_DISABLED_KEY,
} from "./disable-when-offline.directive.ts";
export { HomePageComponent, homeAudience } from "./home-page.component.ts";
export type { HomeAudience } from "./home-page.component.ts";
export { NotFoundPageComponent } from "./not-found-page.component.ts";
export { shellBaseRoutes } from "./shell-routes.ts";
export { SHELL_MAIN_ID, ShellComponent } from "./shell.component.ts";
export { SHELL_LAYOUT_BREAKPOINTS } from "./shell-layout.ts";
export type { ShellLayoutName } from "./shell-layout.ts";
export { SHELL_STYLES } from "./shell-styles.ts";
export { ShellViewportService } from "./shell-viewport.service.ts";
export {
  NAV_BLOCK_SIZE_PROPERTY,
  SAFE_AREA_PROPERTIES,
  applyNavigationInset,
  applySafeAreaInsets,
  observeBottomNavigation,
} from "./viewport-insets.ts";
export { buildNavigation } from "./shell-navigation.ts";
export { SHELL_SESSION } from "./shell-session.ts";
export type { ShellOperationResult, ShellSession } from "./shell-session.ts";
export {
  ActiveOrganizationSwitchService,
  ORGANIZATION_SWITCH_FAILED_KEY,
  ORGANIZATION_SWITCH_HOME_PATH,
} from "./active-organization-switch.service.ts";
export type { OrganizationSwitchResult } from "./active-organization-switch.service.ts";
export type {
  FeatureRouteConfig,
  FeatureRouteData,
  FeatureRouteGuardFactory,
  FeatureRouteGuards,
  RegisterFeatureRoutesOptions,
  TitleTranslate,
} from "./feature-route-config.ts";
