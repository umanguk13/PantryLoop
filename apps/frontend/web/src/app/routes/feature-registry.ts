import type { FeatureRouteConfig } from "@pantryloop/frontend/core/layout";

/**
 * The feature areas of this application. Empty in PL-001: the Shell then shows the role-aware home
 * page that says no modules are enabled (Requirement 6.2). A later spec adds one
 * `FeatureRouteConfig` here per feature library. The same list feeds the route table and the
 * Shell navigation.
 */
export const APP_FEATURE_ROUTES: readonly FeatureRouteConfig[] = [];
