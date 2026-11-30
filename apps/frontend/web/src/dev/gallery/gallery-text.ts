import { inject } from "@angular/core";
import { TranslocoService } from "@jsverse/transloco";
import {
  PSEUDO_LOCALE,
  pseudoLocalizeMessage,
} from "@pantryloop/frontend/core/i18n";
import { UI_TRANSLATE } from "@pantryloop/frontend/shared/ui";

/**
 * Marker for the gallery sections. `tools/scripts/web-build-profiles.test.mjs` asserts it is
 * absent from production and production-native output and present in development output
 * (Requirement 35.3).
 */
export const GALLERY_CONTENT_MARKER = "PANTRYLOOP_GALLERY_CONTENT_5b2f08";

/**
 * Gallery-only strings that the UI_Library components receive as translation keys. They live
 * here, not in a catalog, because the gallery is development-only (see the i18n checker
 * exemption for `src/dev`). Keys that are not listed fall through to the application catalogs.
 */
export const GALLERY_TEXT: Readonly<Record<string, string>> = {
  // One title per variant, so the three empty-state regions have distinct accessible names.
  "gallery.empty.title.card": "No donations yet (card)",
  "gallery.empty.title.list": "No donations yet (list)",
  "gallery.empty.title.page": "No donations yet (page)",
  "gallery.empty.description": "Listings you create will appear here.",
  "gallery.form.name.label": "Donation name",
  "gallery.form.name.hint": "Shown to NGOs in the marketplace.",
  "gallery.form.quantity.label": "Quantity",
  "gallery.form.quantity.error": "Enter a quantity greater than zero.",
  "gallery.form.note.label": "Pickup note",
  "gallery.form.note.hint":
    "Optional. Do not enter an address or phone number.",
};

type TranslateFn = (key: string) => string;

/**
 * Translate function for the gallery subtree. Gallery keys come from `GALLERY_TEXT` (pseudo
 * localized under en-XA), every other key goes to the application's translate function.
 * Call in an injection context.
 */
export function createGalleryTranslate(): TranslateFn {
  const parent = inject(UI_TRANSLATE, { skipSelf: true });
  const transloco = inject(TranslocoService);
  return (key: string): string => {
    const own = GALLERY_TEXT[key];
    if (own === undefined) return parent(key);
    return transloco.getActiveLang() === PSEUDO_LOCALE
      ? pseudoLocalizeMessage(own)
      : own;
  };
}
