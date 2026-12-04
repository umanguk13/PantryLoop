import {
  FALLBACK_LOCALE,
  isSupportedLocale,
  type SupportedLocale,
} from "./locales.ts";

/**
 * Each language is named in its own script, so a user can find it whatever the current
 * UI language is. These are proper names, not translatable UI text.
 */
export const LOCALE_NATIVE_NAMES: Readonly<Record<SupportedLocale, string>> = {
  en: "English",
  gu: "ગુજરાતી",
  hi: "हिन्दी",
};

export interface LanguageOption {
  readonly locale: SupportedLocale;
  readonly nativeName: string;
  readonly active: boolean;
}

/**
 * Locales the selector offers: those in `RuntimeConfig.enabledLocales` that the
 * infrastructure supports, without duplicates, in the configured order
 * (Requirement 13.10). Unreviewed locales are left out of the config, so they never
 * appear. When nothing usable remains, English is offered so the list is never empty.
 */
export function selectableLocales(
  enabledLocales: readonly string[],
): readonly SupportedLocale[] {
  const result: SupportedLocale[] = [];
  for (const value of enabledLocales) {
    if (isSupportedLocale(value) && !result.includes(value)) result.push(value);
  }
  return result.length > 0 ? result : [FALLBACK_LOCALE];
}

/** Selector model: one option per enabled locale, with the active one marked. */
export function createLanguageSelectorModel(
  enabledLocales: readonly string[],
  activeLocale: string,
): readonly LanguageOption[] {
  return selectableLocales(enabledLocales).map((locale) => ({
    locale,
    nativeName: LOCALE_NATIVE_NAMES[locale],
    active: locale === activeLocale,
  }));
}

/**
 * Returns `requested` when the selector offers it, otherwise `fallback` when offered,
 * otherwise the first offered locale. Guards against selecting a hidden locale.
 */
export function resolveSelectableLocale(
  requested: string,
  enabledLocales: readonly string[],
  fallback: string = FALLBACK_LOCALE,
): SupportedLocale {
  const offered = selectableLocales(enabledLocales);
  const pick = (value: string): SupportedLocale | undefined =>
    offered.find((locale) => locale === value);
  return pick(requested) ?? pick(fallback) ?? offered[0] ?? FALLBACK_LOCALE;
}
