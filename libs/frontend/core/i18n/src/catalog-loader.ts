import { Injectable, InjectionToken, inject } from "@angular/core";
import type {
  Translation,
  TranslocoLoader,
  TranslocoLoaderData,
} from "@jsverse/transloco";
import { isSupportedLocale } from "./locales.ts";
import { PSEUDO_LOCALE, pseudoLocalizeCatalog } from "./pseudo-locale.ts";

/**
 * Enables the pseudo-locale (Requirement 13.9). Off by default; `provideI18n` turns it on
 * only in non-production builds.
 */
export const I18N_PSEUDO_LOCALE_ENABLED = new InjectionToken<boolean>(
  "I18N_PSEUDO_LOCALE_ENABLED",
  { providedIn: "root", factory: () => false },
);

/** Base URL under which per-scope catalogs are served, without a trailing slash. */
export const I18N_CATALOG_BASE_URL = new InjectionToken<string>(
  "I18N_CATALOG_BASE_URL",
  { providedIn: "root", factory: () => "assets/i18n" },
);

export type CatalogFetch = (url: string) => Promise<Response>;

/** Fetch used to read catalogs. Replaceable in tests. */
export const I18N_CATALOG_FETCH = new InjectionToken<CatalogFetch>(
  "I18N_CATALOG_FETCH",
  {
    providedIn: "root",
    factory: () => (url) => globalThis.fetch(url, { credentials: "omit" }),
  },
);

const SCOPE_PATTERN = /^[a-z][a-z0-9-]*$/;

function isTranslation(value: unknown): value is Translation {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Loads one JSON catalog per scope and locale at runtime: `<base>/<scope>/<lang>.json`
 * (Requirement 13.1). Transloco calls it only for the active locale, the fallback
 * locale and scopes that a route or component asks for, so the load stays lazy.
 */
// @no-session-data: public translation catalogs
@Injectable()
export class ScopeCatalogLoader implements TranslocoLoader {
  private readonly baseUrl = inject(I18N_CATALOG_BASE_URL);
  private readonly fetchCatalog = inject(I18N_CATALOG_FETCH);
  private readonly pseudoEnabled = inject(I18N_PSEUDO_LOCALE_ENABLED);
  private readonly requests = new Map<string, Promise<Translation>>();

  /**
   * Transloco passes the catalog path as `path`: `<lang>` for the global catalog and
   * `<scope>/<lang>` for a scope, with `data.scope` set for scopes.
   */
  async getTranslation(
    path: string,
    data?: TranslocoLoaderData,
  ): Promise<Translation> {
    const scope = data?.scope;
    const lang = scope === undefined ? path : path.slice(scope.length + 1);
    if (scope !== undefined && path !== `${scope}/${lang}`) {
      throw new Error(`Catalog path does not match scope: ${path}`);
    }
    const pseudo = this.pseudoEnabled && lang === PSEUDO_LOCALE;
    if (!pseudo && !isSupportedLocale(lang)) {
      throw new Error(`Unsupported locale: ${lang}`);
    }
    if (scope !== undefined && !SCOPE_PATTERN.test(scope)) {
      throw new Error(`Invalid translation scope: ${scope}`);
    }
    // The pseudo-locale is derived from the English catalog; no catalog file exists for it.
    const sourcePath = pseudo
      ? `${path.slice(0, path.length - lang.length)}en`
      : path;
    const url = `${this.baseUrl}/${sourcePath}.json`;
    // Transloco also requests the fallback locale, which is the active locale when it is
    // English. Sharing the request avoids a second download of the same catalog.
    let pending = this.requests.get(url);
    if (pending === undefined) {
      pending = this.readCatalog(url, sourcePath);
      this.requests.set(url, pending);
      pending.catch(() => this.requests.delete(url));
    }
    return pseudo ? pending.then(pseudoLocalizeCatalog) : pending;
  }

  private async readCatalog(url: string, path: string): Promise<Translation> {
    const response = await this.fetchCatalog(url);
    if (!response.ok) {
      throw new Error(`Catalog ${path} failed with status ${response.status}`);
    }
    const body: unknown = await response.json();
    if (!isTranslation(body)) {
      throw new Error(`Catalog ${path} is not a JSON object`);
    }
    return body;
  }
}
