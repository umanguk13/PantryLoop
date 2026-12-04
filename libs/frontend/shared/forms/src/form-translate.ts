import { InjectionToken } from "@angular/core";

/** Resolves a translation key to display text. Provided by the app through core/i18n. */
export type FormTranslateFn = (key: string) => string;

/**
 * shared/forms may not depend on core/i18n, so the app provides the translation function.
 * The default returns the key unchanged, which keeps tests and unprovided contexts safe.
 */
export const FORM_TRANSLATE = new InjectionToken<FormTranslateFn>(
  "FORM_TRANSLATE",
  {
    providedIn: "root",
    factory: () => (key: string) => key,
  },
);
