import { canAccessRoute } from "@pantryloop/frontend/core/permissions";
import type { RequestContext } from "@pantryloop/frontend/shared/models";
import type { FeatureRouteConfig } from "./feature-route-config.ts";

/**
 * Registered feature routes that the session may see in the navigation, in registration order of
 * the input (callers pass the sorted list from `injectFeatureRoutes()`).
 *
 * Hidden: `showInNavigation === false`, and every config the `core/permissions` predicate denies.
 * A missing context shows nothing. This only hides links. Route guards and the backend decide access.
 */
export function buildNavigation(
  configs: readonly FeatureRouteConfig[],
  context: RequestContext | null,
): readonly FeatureRouteConfig[] {
  if (context === null) return [];
  return configs.filter(
    (config) =>
      config.showInNavigation !== false && canAccessRoute(context, config),
  );
}
