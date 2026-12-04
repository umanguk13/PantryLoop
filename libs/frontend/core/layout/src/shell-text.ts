import type { TranslocoService } from "@jsverse/transloco";
import { catchError, of, type Observable } from "rxjs";

/**
 * Translates a key from route data (`titleKey`, `navLabelKey`). Keys carry their catalog scope as the
 * first segment, for example `donor.title` is key `title` in scope `donor`. The scope is loaded with the
 * lookup, so a feature catalog does not have to be loaded by the feature route first.
 *
 * Emits again when the active language changes. Emits `null` when the catalog cannot be loaded, so a
 * failed download degrades to a fallback text instead of breaking the Shell.
 */
export function translateKey(
  transloco: TranslocoService,
  key: string,
): Observable<string | null> {
  const dot = key.indexOf(".");
  const source =
    dot > 0
      ? transloco.selectTranslate<string>(
          key.slice(dot + 1),
          {},
          { scope: key.slice(0, dot) },
        )
      : transloco.selectTranslate<string>(key);
  return source.pipe(catchError(() => of(null)));
}
