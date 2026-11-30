import { InjectionToken } from "@angular/core";

/** Resolves a translation key to display text. Provided by the app through core/i18n. */
export type UiTranslateFn = (key: string) => string;

/**
 * shared/ui may not depend on core/i18n, so the app provides the translation function.
 * The default returns the key unchanged, which keeps tests and unprovided contexts safe.
 */
export const UI_TRANSLATE = new InjectionToken<UiTranslateFn>("UI_TRANSLATE", {
  providedIn: "root",
  factory: () => (key: string) => key,
});
