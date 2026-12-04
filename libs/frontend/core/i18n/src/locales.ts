/** Locales the i18n infrastructure knows. Which of them the UI offers is decided elsewhere (Requirement 13.10). */
export const SUPPORTED_LOCALES = ["en", "gu", "hi"] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

/** English is the catalog that every other locale falls back to (Requirement 13.1, 13.4). */
export const FALLBACK_LOCALE: SupportedLocale = "en";

/** Translation scope of the application shell. */
export const SHELL_SCOPE = "shell";

export function isSupportedLocale(value: string): value is SupportedLocale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}
