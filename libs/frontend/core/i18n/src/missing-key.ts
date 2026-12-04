import { Injectable, InjectionToken, inject } from "@angular/core";
import { TranslocoService } from "@jsverse/transloco";
import { FALLBACK_LOCALE } from "./locales.ts";

/**
 * Report of one translation key that is missing in a locale (Requirement 13.4).
 * Structurally identical to `I18nMissingKeyEvent` in `core/platform`, minus the `type`
 * tag, so the application can forward it without this library importing the platform.
 */
export interface MissingKeyReport {
  readonly translationKey: string;
  readonly locale: string;
}

/** Receives missing-key reports. */
export type MissingKeySink = (report: MissingKeyReport) => void;

/**
 * Sink for missing-key reports. `core/i18n` may not depend on `core/platform`
 * (Library Catalogue), so the application wires it to the Telemetry_Port:
 *
 *     { provide: I18N_MISSING_KEY_SINK, useFactory: () => {
 *         const telemetry = inject(TELEMETRY);
 *         return (r) => telemetry.record({ type: "i18n-missing-key", ...r });
 *     } }
 *
 * The default discards reports. Production builds never call the sink.
 */
export const I18N_MISSING_KEY_SINK = new InjectionToken<MissingKeySink>(
  "I18N_MISSING_KEY_SINK",
  { providedIn: "root", factory: () => () => undefined },
);

/** Whether misses are reported to the sink. True in non-production builds only. */
export const I18N_REPORT_MISSING_KEYS = new InjectionToken<boolean>(
  "I18N_REPORT_MISSING_KEYS",
  { providedIn: "root", factory: () => false },
);

/**
 * Transloco resolves a key missing in the active locale from the English catalog
 * (`missingHandler.useFallbackTranslation`, Requirement 13.4) but does so silently and
 * offers no hook. This subclass leaves that resolution untouched and reports each
 * miss once per key and locale. A key that English lacks too is reported for `en`
 * and rendered as the key itself, so the gap stays visible.
 */
// @no-session-data: translation lookup only
@Injectable()
export class ReportingTranslocoService extends TranslocoService {
  private readonly missingSink = inject(I18N_MISSING_KEY_SINK);
  private readonly reportMissing = inject(I18N_REPORT_MISSING_KEYS);
  private readonly reportedMisses = new Set<string>();

  override translate<T = string>(
    ...args: Parameters<TranslocoService["translate"]>
  ): T {
    const result = super.translate<T>(...args);
    if (this.reportMissing) this.checkMiss(args[0], args[2]);
    return result;
  }

  private checkMiss(key: unknown, lang: string | undefined): void {
    if (typeof key !== "string" || key === "") return;
    // Scoped lookups use `<scope>/<locale>`. Their catalogs are merged into the locale
    // catalog with keys prefixed by the scope.
    const parts = (lang ?? this.getActiveLang()).split("/");
    const locale = parts[parts.length - 1] ?? FALLBACK_LOCALE;
    const scope = parts.length > 1 ? parts.slice(0, -1).join("/") : undefined;
    const fullKey = scope === undefined ? key : `${scope}.${key}`;
    const catalog = this.getTranslation(locale) as Record<string, unknown>;
    // Nested keys are stored flat. Anything else present counts as found.
    if (catalog[fullKey]) return;
    const id = `${locale}\u0000${fullKey}`;
    if (this.reportedMisses.has(id)) return;
    this.reportedMisses.add(id);
    try {
      this.missingSink({ translationKey: fullKey, locale });
    } catch {
      // Reporting must never break rendering.
    }
  }
}
