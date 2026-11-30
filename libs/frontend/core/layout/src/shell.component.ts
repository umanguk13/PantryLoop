import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  Input,
  ViewChild,
  afterNextRender,
  computed,
  inject,
  signal,
  type Signal,
} from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { Title } from "@angular/platform-browser";
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  NavigationStart,
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
  type ActivatedRouteSnapshot,
} from "@angular/router";
import { TranslocoService } from "@jsverse/transloco";
import {
  FALLBACK_LOCALE,
  createLanguageSelectorModel,
  resolveSelectableLocale,
} from "@pantryloop/frontend/core/i18n";
import {
  BehaviorSubject,
  catchError,
  combineLatest,
  map,
  of,
  switchMap,
  type Observable,
} from "rxjs";
import { ActiveOrganizationSwitcherComponent } from "./active-organization-switcher.component.ts";
import { OfflineStateComponent } from "@pantryloop/frontend/shared/ui";
import { ConnectivityService } from "./connectivity.service.ts";
import { OfflineBannerComponent } from "./offline-banner.component.ts";
import { injectFeatureRoutes } from "./feature-route-config.ts";
import { buildNavigation } from "./shell-navigation.ts";
import { SHELL_STYLES } from "./shell-styles.ts";
import { ShellViewportService } from "./shell-viewport.service.ts";
import { SHELL_SESSION } from "./shell-session.ts";
import { translateKey } from "./shell-text.ts";

interface NavigationItem {
  readonly path: string;
  readonly link: string;
  readonly iconToken: string;
  readonly label: string;
}

/** Id of the `main` landmark. The skip link and tests target it. */
export const SHELL_MAIN_ID = "pl-shell-main";

/** Route path without query string and fragment. Only the path decides whether focus moves. */
function pathOf(url: string): string {
  return url.split(/[?#]/)[0] ?? "";
}

/** The `titleKey` of the deepest activated route that declares one. */
function currentTitleKey(root: ActivatedRouteSnapshot): string | null {
  let key: string | null = null;
  for (
    let route: ActivatedRouteSnapshot | null = root;
    route !== null;
    route = route.firstChild
  ) {
    const value: unknown = route.data["titleKey"];
    if (typeof value === "string" && value.length > 0) key = value;
  }
  return key;
}

/**
 * True when the deepest activated route shows server data. Routes opt out with the static route
 * data `offlineSafe: true` (the home and not-found pages do). Everything else, including every
 * feature route, is server-dependent by default (Requirement 23.5).
 */
function routeNeedsServer(root: ActivatedRouteSnapshot): boolean {
  let needs = true;
  for (
    let route: ActivatedRouteSnapshot | null = root;
    route !== null;
    route = route.firstChild
  ) {
    const value: unknown = route.data["offlineSafe"];
    if (typeof value === "boolean") needs = !value;
  }
  return needs;
}

/**
 * Application frame (Requirements 6.5, 6.6, 7.1, 7.2, 10.1, 10.2).
 *
 * DOM order is the keyboard order: skip link, banner (header), navigation, main, contentinfo.
 * The navigation is one `nav` element that CSS places as a bottom bar, a side rail or a side
 * navigation depending on the viewport (four layouts, see `SHELL_LAYOUT_BREAKPOINTS`).
 *
 * On every route path change the Shell sets the document title from the route's `titleKey`, moves
 * focus to the `h1` of the main content and announces the title through a polite live region. Page
 * components therefore start their own headings at `h2`. The first navigation after start-up sets
 * the title only, so it does not take focus away from the skip link.
 *
 * Extension slots (content projection):
 * - `[plShellHeaderActions]`: extra header actions. The organization switcher (shown for more than
 *   one membership) is part of the Shell and needs no projection (task 25.7)
 * - `[plShellBanner]`: extra full-width strip under the header bar. The offline banner is part of the
 *   Shell and follows `NETWORK_STATUS` (25.7)
 * - `[plShellFooter]`: footer content
 * - `[plShellMainReplacement]`: shown in the main region in place of the router outlet while
 *   `contentReplaced` is true
 *
 * Offline (Requirements 23.5, 23.7): while `NETWORK_STATUS` reports no connectivity, a route that
 * depends on server data is replaced by the offline state. The routed component is destroyed, so
 * no earlier donation, reservation, pickup or delivery data stays on screen as current. When
 * connectivity returns the outlet is created again and the component loads its data from the
 * Gateway before showing anything.
 */
@Component({
  selector: "pl-shell",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    ActiveOrganizationSwitcherComponent,
    OfflineBannerComponent,
    OfflineStateComponent,
  ],
  template: `
    <a
      class="pl-shell__skip"
      href="#pl-shell-main"
      (click)="skipToContent($event)"
    >
      {{ skipToContentText() }}
    </a>
    <div class="pl-shell">
      <header class="pl-shell__header">
        <div class="pl-shell__bar">
          <a class="pl-shell__brand" routerLink="/">{{ appName() }}</a>
          <div class="pl-shell__actions">
            <ng-content select="[plShellHeaderActions]" />
            <pl-active-organization-switcher />
            @if (notificationText() !== "") {
              <span class="pl-shell__notifications">{{
                notificationText()
              }}</span>
            }
            @if (languages().length > 1) {
              <label class="pl-shell__language">
                <span class="pl-shell__language-label">{{
                  languageLabelText()
                }}</span>
                <select
                  class="pl-shell__language-select"
                  (change)="selectLanguage($event)"
                >
                  @for (option of languages(); track option.locale) {
                    <option
                      [value]="option.locale"
                      [attr.lang]="option.locale"
                      [selected]="option.active"
                    >
                      {{ option.nativeName }}
                    </option>
                  }
                </select>
              </label>
            }
          </div>
        </div>
        <pl-offline-banner />
        <ng-content select="[plShellBanner]" />
      </header>
      <nav #nav class="pl-shell__nav" [attr.aria-label]="navigationLabelText()">
        <ul class="pl-shell__nav-list">
          @for (item of navigation(); track item.path) {
            <li class="pl-shell__nav-item">
              <a
                class="pl-shell__nav-link"
                [routerLink]="item.link"
                routerLinkActive="pl-shell__nav-link--active"
                ariaCurrentWhenActive="page"
              >
                <span
                  class="pl-shell__icon"
                  aria-hidden="true"
                  [attr.data-icon]="item.iconToken"
                ></span>
                <span class="pl-shell__nav-label">{{ item.label }}</span>
              </a>
            </li>
          }
        </ul>
      </nav>
      <main
        #main
        class="pl-shell__main"
        id="pl-shell-main"
        tabindex="-1"
        [attr.aria-busy]="navigating() ? 'true' : null"
      >
        <h1 #mainHeading class="pl-shell__heading" tabindex="-1">
          {{ pageHeading() }}
        </h1>
        @if (navigating()) {
          <p class="pl-shell__loading" role="status">{{ loadingText() }}</p>
        }
        @if (contentReplaced) {
          <ng-content select="[plShellMainReplacement]" />
        } @else if (showOffline()) {
          <pl-offline-state variant="page" [headingLevel]="2" />
        } @else {
          <router-outlet />
        }
      </main>
      <footer class="pl-shell__footer">
        <ng-content select="[plShellFooter]" />
        <span class="pl-shell__footer-name">{{ appName() }}</span>
      </footer>
    </div>
    <div
      class="pl-shell__live"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {{ announcement() }}
    </div>
  `,
  styles: SHELL_STYLES,
})
export class ShellComponent {
  private readonly session = inject(SHELL_SESSION);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  private readonly documentTitle = inject(Title);
  private readonly injector = inject(Injector);
  private readonly features = injectFeatureRoutes();

  @ViewChild("main", { static: true })
  private main?: ElementRef<HTMLElement>;
  @ViewChild("mainHeading", { static: true })
  private mainHeading?: ElementRef<HTMLElement>;
  @ViewChild("nav", { static: true })
  private nav?: ElementRef<HTMLElement>;
  private readonly viewport = inject(ShellViewportService);

  /** Locales the language selector offers, normally `RuntimeConfig.enabledLocales`. */
  @Input() set enabledLocales(value: readonly string[]) {
    this.enabledLocalesState.set(value);
  }
  /**
   * When true, the main region shows the `[plShellMainReplacement]` slot instead of the router
   * outlet (Requirement 8.6). The header, navigation and footer stay as they are. The app uses this
   * to contain a failed route component.
   */
  @Input() contentReplaced = false;
  /**
   * Unread notification count shown in the header. `null` (default) shows nothing. Only a number is
   * shown, never notification content.
   */
  @Input() set notificationCount(value: number | null | undefined) {
    this.notificationCountState.next(
      typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.floor(value)
        : null,
    );
  }

  private readonly enabledLocalesState = signal<readonly string[]>([
    FALLBACK_LOCALE,
  ]);
  private readonly notificationCountState = new BehaviorSubject<number | null>(
    null,
  );
  private readonly titleKey = new BehaviorSubject<string | null>(null);
  private pendingFocus = false;
  private seenNavigation = false;
  private lastPath: string | null = null;

  protected readonly skipToContentText = this.shellText(
    this.transloco.selectTranslate("skipToContent", {}, { scope: "shell" }),
    "shell.skipToContent",
  );
  protected readonly navigationLabelText = this.shellText(
    this.transloco.selectTranslate("navigationLabel", {}, { scope: "shell" }),
    "shell.navigationLabel",
  );
  protected readonly languageLabelText = this.shellText(
    this.transloco.selectTranslate("languageLabel", {}, { scope: "shell" }),
    "shell.languageLabel",
  );
  protected readonly loadingText = this.shellText(
    this.transloco.selectTranslate("loading", {}, { scope: "shell" }),
    "shell.loading",
  );
  protected readonly appName = this.shellText(
    this.transloco.selectTranslate("appName", {}, { scope: "shell" }),
    "shell.appName",
  );
  protected readonly notificationText: Signal<string> = toSignal(
    this.notificationCountState.pipe(
      switchMap((count) =>
        count === null
          ? of("")
          : this.transloco
              .selectTranslate(
                "notificationCount",
                { count },
                { scope: "shell" },
              )
              .pipe(catchError(() => of(""))),
      ),
    ),
    { initialValue: "" },
  );

  /** `/me` context of the session. Filters the navigation only. */
  protected readonly context = toSignal(this.session.context, {
    initialValue: null,
  });
  /** Active organization id from the context, for extension slots. Not rendered. */
  readonly activeOrganizationId: Signal<string | undefined> = computed(
    () => this.context()?.activeOrganizationId,
  );

  protected readonly navigation: Signal<readonly NavigationItem[]> = toSignal(
    this.session.context.pipe(
      map((context) => buildNavigation(this.features, context)),
      switchMap((configs) =>
        configs.length === 0
          ? of<readonly NavigationItem[]>([])
          : combineLatest(
              configs.map((config) =>
                translateKey(this.transloco, config.navLabelKey).pipe(
                  map((label): NavigationItem => ({
                    path: config.path,
                    link: `/${config.path}`,
                    iconToken: config.iconToken,
                    label: label ?? config.navLabelKey,
                  })),
                ),
              ),
            ),
      ),
    ),
    { initialValue: [] },
  );

  private readonly activeLanguage = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  protected readonly languages = computed(() =>
    createLanguageSelectorModel(
      this.enabledLocalesState(),
      this.activeLanguage(),
    ),
  );

  private readonly connectivity = inject(ConnectivityService);
  private readonly serverDependentRoute = signal(false);
  /** True while offline on a route that shows server data. */
  protected readonly showOffline = computed(
    () => !this.connectivity.online() && this.serverDependentRoute(),
  );

  protected readonly navigating = signal(false);
  /** Text of the main heading: the page title, or the application name when the route has none. */
  protected readonly pageHeading = signal("");
  /** Live-region text. Set after each route change, once the title is known. */
  protected readonly announcement = signal("");

  constructor() {
    combineLatest([this.titleKey, this.appNameSource()])
      .pipe(
        switchMap(([key, app]) =>
          (key === null ? of(null) : translateKey(this.transloco, key)).pipe(
            map((page) => ({ page, app })),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe(({ page, app }) => {
        this.applyTitle(page, app);
      });

    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) {
        this.navigating.set(true);
      } else if (event instanceof NavigationEnd) {
        this.navigating.set(false);
        this.onNavigated(event.urlAfterRedirects);
      } else if (
        event instanceof NavigationCancel ||
        event instanceof NavigationError ||
        event instanceof NavigationSkipped
      ) {
        this.navigating.set(false);
      }
    });

    afterNextRender(
      () => {
        if (this.nav !== undefined) this.viewport.start(this.nav.nativeElement);
      },
      { injector: this.injector },
    );

    if (this.router.navigated) {
      this.seenNavigation = true;
      this.lastPath = pathOf(this.router.url);
      this.serverDependentRoute.set(
        routeNeedsServer(this.router.routerState.snapshot.root),
      );
      this.titleKey.next(
        currentTitleKey(this.router.routerState.snapshot.root),
      );
    }
  }

  /** Moves focus to `main` without changing the URL, so no fragment lands in the history. */
  protected skipToContent(event: Event): void {
    event.preventDefault();
    this.main?.nativeElement.focus();
  }

  protected selectLanguage(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.transloco.setActiveLang(
      resolveSelectableLocale(value, this.enabledLocalesState()),
    );
  }

  private appNameSource(): Observable<string> {
    return this.transloco
      .selectTranslate("appName", {}, { scope: "shell" })
      .pipe(catchError(() => of("shell.appName")));
  }

  private shellText(
    source: Observable<string>,
    fallback: string,
  ): Signal<string> {
    return toSignal(source.pipe(catchError(() => of(fallback))), {
      initialValue: "",
    });
  }

  private onNavigated(url: string): void {
    const path = pathOf(url);
    this.serverDependentRoute.set(
      routeNeedsServer(this.router.routerState.snapshot.root),
    );
    const first = !this.seenNavigation;
    const changed = path !== this.lastPath;
    this.seenNavigation = true;
    this.lastPath = path;
    // Query-only and fragment-only changes keep title, focus and announcement as they are.
    if (!first && !changed) return;
    // The first navigation sets the title only, so it does not pull focus from the skip link.
    this.pendingFocus = !first;
    this.titleKey.next(currentTitleKey(this.router.routerState.snapshot.root));
  }

  private applyTitle(page: string | null, app: string): void {
    const heading = page === null || page === "" ? app : page;
    this.pageHeading.set(heading);
    this.documentTitle.setTitle(heading === app ? app : `${heading} | ${app}`);
    if (!this.pendingFocus) return;
    this.pendingFocus = false;
    this.announcement.set(heading);
    afterNextRender(
      () => {
        this.mainHeading?.nativeElement.focus();
      },
      { injector: this.injector },
    );
  }
}
