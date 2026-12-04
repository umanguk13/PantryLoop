import { DOCUMENT } from "@angular/common";
import {
  inject,
  provideEnvironmentInitializer,
  type EnvironmentProviders,
  type Provider,
} from "@angular/core";
import {
  provideTransloco,
  provideTranslocoScope,
  TranslocoService,
} from "@jsverse/transloco";
import { provideTranslocoMessageformat } from "@jsverse/transloco-messageformat";
import {
  I18N_PSEUDO_LOCALE_ENABLED,
  ScopeCatalogLoader,
} from "./catalog-loader.ts";
import { PSEUDO_LOCALE } from "./pseudo-locale.ts";
import {
  ReportingTranslocoService,
  I18N_REPORT_MISSING_KEYS,
} from "./missing-key.ts";
import {
  FALLBACK_LOCALE,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "./locales.ts";

export interface I18nOptions {
  /** Locale used until the user or Runtime_Config selects another one. Defaults to English. */
  readonly defaultLocale?: SupportedLocale;
  /** Production builds silence Transloco's console diagnostics. */
  readonly production: boolean;
  /**
   * Adds the pseudo-locale `en-XA` (Requirement 13.9) for layout testing. Not allowed in
   * production builds; `provideI18n` throws if both are set.
   */
  readonly pseudoLocale?: boolean;
}

/**
 * Keeps `<html lang>` equal to the active locale: set once at start-up and again on
 * every locale change (Requirement 10.5).
 */
function syncDocumentLang(): void {
  const doc = inject(DOCUMENT);
  const transloco = inject(TranslocoService);
  // The subscription lives as long as the root injector, which is the application.
  transloco.langChanges$.subscribe((lang) => {
    doc.documentElement.lang = lang;
  });
}

/**
 * Registers Transloco with runtime catalog loading, ICU message syntax and the
 * English fallback (Requirements 13.1, 13.3), and the document `lang` sync.
 */
export function provideI18n(
  options: I18nOptions,
): (EnvironmentProviders | Provider)[] {
  if (options.pseudoLocale === true && options.production) {
    throw new Error("The pseudo-locale is not available in production builds.");
  }
  const pseudo = options.pseudoLocale === true;
  return [
    ...provideTransloco({
      config: {
        availableLangs: pseudo
          ? [...SUPPORTED_LOCALES, PSEUDO_LOCALE]
          : [...SUPPORTED_LOCALES],
        defaultLang: options.defaultLocale ?? FALLBACK_LOCALE,
        fallbackLang: FALLBACK_LOCALE,
        reRenderOnLangChange: true,
        prodMode: options.production,
        missingHandler: { useFallbackTranslation: true },
      },
      loader: ScopeCatalogLoader,
    }),
    { provide: I18N_PSEUDO_LOCALE_ENABLED, useValue: pseudo },
    { provide: TranslocoService, useClass: ReportingTranslocoService },
    { provide: I18N_REPORT_MISSING_KEYS, useValue: !options.production },
    provideTranslocoMessageformat(),
    provideEnvironmentInitializer(syncDocumentLang),
  ];
}

/**
 * Loads the catalog scope with a route or component, not at start-up
 * (Requirement 13.1). Use in `Route.providers` or `Component.providers`.
 */
export function provideI18nScope(...scopes: readonly string[]): Provider[] {
  return provideTranslocoScope(...scopes);
}
