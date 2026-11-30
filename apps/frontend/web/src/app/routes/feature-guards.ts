import type { CanMatchFn } from "@angular/router";
import {
  activeOrganizationGuard,
  authGuard,
  organizationStatusGuard,
  roleGuard,
} from "@pantryloop/frontend/core/auth";
import type {
  FeatureRouteConfig,
  FeatureRouteGuards,
} from "@pantryloop/frontend/core/layout";
import type { PlatformRole } from "@pantryloop/frontend/shared/models";

/**
 * `canMatch` guards for one registered feature (Requirements 6.7, 17.7), built from the
 * `core/auth` guards. They keep the chunk of a route the user cannot use from being downloaded.
 * They are a convenience. The Gateway and every service authorize each request again.
 *
 * - Always `authGuard`.
 * - `roles` adds `roleGuard`. `validateFeatureRouteConfigs` has already checked the role names.
 * - `requiredOrganizationStatus` adds `organizationStatusGuard`, which reads the status from the
 *   route data that `registerFeatureRoutes` sets.
 * - `requiresActiveOrganization` without a status adds `activeOrganizationGuard`.
 */
export function canMatchFor(config: FeatureRouteConfig): readonly CanMatchFn[] {
  const guards: CanMatchFn[] = [authGuard];
  const roles = config.roles ?? [];
  if (roles.length > 0) guards.push(roleGuard(roles as PlatformRole[]));
  if (config.requiredOrganizationStatus !== undefined) {
    guards.push(organizationStatusGuard);
  } else if (config.requiresActiveOrganization === true) {
    guards.push(activeOrganizationGuard);
  }
  return guards;
}

export const APP_FEATURE_GUARDS: FeatureRouteGuards = { canMatchFor };
