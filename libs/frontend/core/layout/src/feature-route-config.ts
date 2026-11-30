/**
 * Route-registration convention for feature libraries (Requirements 6.1, 6.3, 6.7, 7.2).
 *
 * A feature library exports one `FeatureRouteConfig`. The app composition root registers it with
 * `provideFeatureRoutes(...)` and builds the root route table with `registerFeatureRoutes(...)`.
 * The Shell navigation (task 25.2) reads the same configs through `injectFeatureRoutes()`.
 *
 * `core/layout` does not import `core/auth` (catalogue). The `canMatch` guards are therefore passed in
 * by the app through `FeatureRouteGuards`. Guards are a convenience that avoids downloading a chunk
 * and are never authorization (Requirement 6.7).
 */
import { inject, InjectionToken, type Provider } from "@angular/core";
import type {
  CanMatchFn,
  LoadChildrenCallback,
  ResolveFn,
  Route,
  Routes,
} from "@angular/router";
import type { RouteAccessRequirement } from "@pantryloop/frontend/core/permissions";
import { PLATFORM_ROLES } from "@pantryloop/frontend/shared/models";

/** Static data placed on every registered route. The Shell reads these fields (tasks 25.2, 6.6). */
export interface FeatureRouteData {
  readonly titleKey: string;
  readonly navLabelKey: string;
  readonly iconToken: string;
  readonly order: number;
  readonly roles: readonly string[];
  /** Read by `core/auth`'s `organizationStatusGuard`. Present only when the config requires a status. */
  readonly requiredOrganizationStatus?: string;
  readonly requiresActiveOrganization?: boolean;
}

/**
 * One feature area. Access fields come from `RouteAccessRequirement` (`roles`,
 * `requiresActiveOrganization`, `requiredOrganizationStatus`).
 */
export interface FeatureRouteConfig extends RouteAccessRequirement {
  /** Single relative path segment prefix, e.g. `donor`. No leading slash, query, fragment or params. */
  readonly path: string;
  /** Translation key for the document title and the page announcement. */
  readonly titleKey: string;
  /** Translation key for the navigation label. */
  readonly navLabelKey: string;
  /** Icon token name resolved by the UI layer. Not an icon asset or URL. */
  readonly iconToken: string;
  /** Ascending navigation order. Ties keep registration order. */
  readonly order: number;
  /** Dynamic import of the feature library entry point (Requirement 6.1). */
  readonly loadChildren: LoadChildrenCallback;
  /** Hidden from navigation when false. Defaults to true. */
  readonly showInNavigation?: boolean;
}

/** Multi-provider registry. Use `provideFeatureRoutes` to add entries and `injectFeatureRoutes` to read. */
export const FEATURE_ROUTES = new InjectionToken<FeatureRouteConfig>(
  "FEATURE_ROUTES",
);

/** Returns a `canMatch` guard list for a config. The app builds them from `core/auth` guards. */
export type FeatureRouteGuardFactory = (
  config: FeatureRouteConfig,
) => readonly CanMatchFn[];

export interface FeatureRouteGuards {
  readonly canMatchFor: FeatureRouteGuardFactory;
}

/** Resolves a translation key to text. The app passes the `core/i18n` translate function. */
export type TitleTranslate = (key: string) => string;

export interface RegisterFeatureRoutesOptions {
  readonly guards?: FeatureRouteGuards;
  /** When given, each route gets a `title` resolver that translates `data.titleKey`. */
  readonly translate?: TitleTranslate;
}

const TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PATH_PATTERN = /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/;

/** True when the config restricts access, so a route must carry a `canMatch` guard. */
export function isRestricted(config: RouteAccessRequirement): boolean {
  return (
    (config.roles?.length ?? 0) > 0 ||
    config.requiresActiveOrganization === true ||
    config.requiredOrganizationStatus !== undefined
  );
}

/** Throws on a malformed config or duplicate path. Run at registration so mistakes fail at startup. */
export function validateFeatureRouteConfigs(
  configs: readonly FeatureRouteConfig[],
): void {
  const seen = new Set<string>();
  for (const c of configs) {
    if (!PATH_PATTERN.test(c.path)) {
      throw new Error(`Invalid feature route path: "${c.path}"`);
    }
    if (seen.has(c.path)) {
      throw new Error(`Duplicate feature route path: "${c.path}"`);
    }
    seen.add(c.path);
    for (const [field, value] of [
      ["titleKey", c.titleKey],
      ["navLabelKey", c.navLabelKey],
      ["iconToken", c.iconToken],
    ] as const) {
      if (!TOKEN_PATTERN.test(value)) {
        throw new Error(`Invalid ${field} for feature route "${c.path}"`);
      }
    }
    if (!Number.isFinite(c.order)) {
      throw new Error(`Invalid order for feature route "${c.path}"`);
    }
    for (const role of c.roles ?? []) {
      if (!PLATFORM_ROLES.includes(role)) {
        throw new Error(`Unknown role "${role}" for feature route "${c.path}"`);
      }
    }
  }
}

/** Orders configs by `order`, then registration order. Does not mutate the input. */
export function sortFeatureRoutes(
  configs: readonly FeatureRouteConfig[],
): FeatureRouteConfig[] {
  return configs
    .map((config, index) => ({ config, index }))
    .sort((a, b) => a.config.order - b.config.order || a.index - b.index)
    .map((entry) => entry.config);
}

/** Registers one or more feature configs as multi-providers of `FEATURE_ROUTES`. */
export function provideFeatureRoutes(
  ...configs: readonly FeatureRouteConfig[]
): Provider[] {
  return configs.map((useValue) => ({
    provide: FEATURE_ROUTES,
    useValue,
    multi: true,
  }));
}

/** Injection-context helper. Returns the sorted registered configs, or `[]` when none are registered. */
export function injectFeatureRoutes(): FeatureRouteConfig[] {
  const registered = inject(FEATURE_ROUTES, { optional: true }) as
    FeatureRouteConfig | readonly FeatureRouteConfig[] | null;
  if (registered === null) return [];
  const list = Array.isArray(registered)
    ? (registered as readonly FeatureRouteConfig[])
    : [registered as FeatureRouteConfig];
  return sortFeatureRoutes(list);
}

/** Builds the route `title` resolver: document title text from the route's `titleKey` data. */
export function createTitleResolver(
  translate: TitleTranslate,
): ResolveFn<string> {
  return (route) => {
    const key = (route.data as Partial<FeatureRouteData>)["titleKey"];
    return typeof key === "string" ? translate(key) : "";
  };
}

export function featureRouteData(config: FeatureRouteConfig): FeatureRouteData {
  return {
    titleKey: config.titleKey,
    navLabelKey: config.navLabelKey,
    iconToken: config.iconToken,
    order: config.order,
    roles: config.roles ?? [],
    ...(config.requiredOrganizationStatus !== undefined && {
      requiredOrganizationStatus: config.requiredOrganizationStatus,
    }),
    ...(config.requiresActiveOrganization !== undefined && {
      requiresActiveOrganization: config.requiresActiveOrganization,
    }),
  };
}

/**
 * Converts configs to lazy Angular routes. Restricted configs must get at least one `canMatch` guard,
 * otherwise this throws (fail closed, Requirement 6.7). No configs yields `[]` (Requirement 6.2).
 */
export function registerFeatureRoutes(
  configs: readonly FeatureRouteConfig[],
  options: RegisterFeatureRoutesOptions = {},
): Routes {
  validateFeatureRouteConfigs(configs);
  const title =
    options.translate === undefined
      ? undefined
      : createTitleResolver(options.translate);
  return sortFeatureRoutes(configs).map((config): Route => {
    const canMatch = [...(options.guards?.canMatchFor(config) ?? [])];
    if (isRestricted(config) && canMatch.length === 0) {
      throw new Error(
        `Restricted feature route "${config.path}" needs canMatch guards`,
      );
    }
    return {
      path: config.path,
      loadChildren: config.loadChildren,
      data: featureRouteData(config),
      ...(canMatch.length > 0 && { canMatch }),
      ...(title !== undefined && { title }),
    };
  });
}
