import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { TranslocoService } from "@jsverse/transloco";
import {
  I18N_PSEUDO_LOCALE_ENABLED,
  LOCALE_NATIVE_NAMES,
  PSEUDO_LOCALE,
  selectableLocales,
} from "@pantryloop/frontend/core/i18n";
import { FORM_TRANSLATE } from "@pantryloop/frontend/shared/forms";
import {
  ThemeService,
  UI_TRANSLATE,
  type ThemeMode,
} from "@pantryloop/frontend/shared/ui";
import { catchError, map, of, switchMap, take } from "rxjs";
import { RUNTIME_CONFIG } from "../../bootstrap/runtime-config.token.ts";
import { GalleryBasicsComponent } from "./gallery-basics.component.ts";
import { GalleryFormsComponent } from "./gallery-forms.component.ts";
import { GalleryStatesComponent } from "./gallery-states.component.ts";
import {
  GALLERY_CONTENT_MARKER,
  createGalleryTranslate,
} from "./gallery-text.ts";

/**
 * Marker asserted absent from production output and present in development output by
 * `tools/scripts/web-build-profiles.test.mjs` (Requirement 35.3).
 */
export const GALLERY_ROUTE_MARKER = "PANTRYLOOP_GALLERY_ROUTE_3e9d41";

interface Choice<T extends string> {
  readonly value: T;
  readonly label: string;
}

const THEME_CHOICES: readonly Choice<ThemeMode>[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

/**
 * Development-only component gallery (Requirements 35.2, 35.3). Renders every UI_Library
 * component in each state, with a theme switch and a locale switch. Production builds replace
 * `dev-routes.ts`, so this component never enters the production module graph.
 *
 * The strings on this page are English only: it is excluded from production, and the i18n
 * checkers exempt `src/dev` for that reason.
 */
@Component({
  selector: "pl-dev-gallery",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    GalleryBasicsComponent,
    GalleryStatesComponent,
    GalleryFormsComponent,
  ],
  providers: [
    { provide: UI_TRANSLATE, useFactory: createGalleryTranslate },
    { provide: FORM_TRANSLATE, useFactory: createGalleryTranslate },
  ],
  template: `
    <div
      class="gallery"
      [attr.data-gallery]="routeMarker"
      [attr.data-gallery-content]="contentMarker"
    >
      <h1>Component gallery (development only)</h1>

      <div class="gallery-controls">
        <fieldset class="gallery-fieldset">
          <legend>Theme</legend>
          @for (choice of themes; track choice.value) {
            <label class="gallery-choice">
              <input
                type="radio"
                name="gallery-theme"
                [value]="choice.value"
                [checked]="theme.mode() === choice.value"
                (change)="setTheme(choice.value)"
              />
              {{ choice.label }}
            </label>
          }
          <p class="gallery-note">Applied theme: {{ theme.resolved() }}</p>
        </fieldset>

        <fieldset class="gallery-fieldset">
          <legend>Locale</legend>
          @for (choice of locales; track choice.value) {
            <label class="gallery-choice">
              <input
                type="radio"
                name="gallery-locale"
                [value]="choice.value"
                [checked]="activeLang() === choice.value"
                (change)="setLocale(choice.value)"
              />
              {{ choice.label }}
            </label>
          }
          <p class="gallery-note">Active locale: {{ activeLang() }}</p>
        </fieldset>
      </div>

      <p class="gallery-note">
        Reduced motion: transitions and the loading indicator follow
        prefers-reduced-motion. Your system currently requests
        {{ reducedMotion ? "reduced motion" : "no motion preference" }}.
      </p>

      @for (lang of renderedLang(); track lang) {
        <div class="gallery-body">
          <pl-dev-gallery-basics />
          <pl-dev-gallery-states />
          <pl-dev-gallery-forms />
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .gallery {
      display: grid;
      gap: var(--pl-space-5);
      padding: var(--pl-space-4);
      color: var(--pl-color-text);
      font-family: var(--pl-font-family-base);
    }
    .gallery-body {
      display: grid;
      gap: var(--pl-space-6);
    }
    .gallery-controls {
      display: flex;
      flex-wrap: wrap;
      gap: var(--pl-space-4);
    }
    .gallery-fieldset {
      border: 1px solid var(--pl-color-border);
      border-radius: var(--pl-radius-md);
    }
    .gallery-choice {
      display: inline-flex;
      align-items: center;
      gap: var(--pl-space-1);
      margin-inline-end: var(--pl-space-3);
      /* WCAG 2.2 target size minimum (2.5.8). */
      min-block-size: 24px;
    }
    .gallery-note {
      margin: 0;
      color: var(--pl-color-text-muted);
    }
  `,
})
export class GalleryComponent {
  protected readonly routeMarker = GALLERY_ROUTE_MARKER;
  protected readonly contentMarker = GALLERY_CONTENT_MARKER;
  protected readonly theme = inject(ThemeService);
  protected readonly themes = THEME_CHOICES;
  private readonly transloco = inject(TranslocoService);
  private readonly config = inject(RUNTIME_CONFIG, { optional: true });
  private readonly doc = inject(DOCUMENT);

  /** Enabled locales, plus the pseudo-locale when `provideI18n` registered it (dev only). */
  protected readonly locales: readonly Choice<string>[] = [
    ...selectableLocales(this.config?.enabledLocales ?? ["en"]).map(
      (value): Choice<string> => ({
        value,
        label: LOCALE_NATIVE_NAMES[value],
      }),
    ),
    ...(inject(I18N_PSEUDO_LOCALE_ENABLED)
      ? [{ value: PSEUDO_LOCALE, label: `${PSEUDO_LOCALE} (pseudo-locale)` }]
      : []),
  ];

  protected readonly activeLang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  /**
   * The language whose `ui` catalog has finished loading. The components translate
   * synchronously, so the body is rebuilt (the `@for` key changes) once the catalog is ready.
   * A failed download still renders, with keys or fallback text.
   */
  protected readonly renderedLang = toSignal(
    this.transloco.langChanges$.pipe(
      switchMap((lang) =>
        this.transloco
          .selectTranslate("state.forbidden.title", {}, { scope: "ui" })
          .pipe(
            take(1),
            catchError(() => of(null)),
            map((): readonly string[] => [lang]),
          ),
      ),
    ),
    { initialValue: [] as readonly string[] },
  );

  protected readonly reducedMotion: boolean = this.prefersReducedMotion();

  protected setTheme(mode: ThemeMode): void {
    void this.theme.setMode(mode);
  }

  protected setLocale(locale: string): void {
    this.transloco.setActiveLang(locale);
  }

  private prefersReducedMotion(): boolean {
    const win = this.doc.defaultView;
    return typeof win?.matchMedia === "function"
      ? win.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false;
  }
}
