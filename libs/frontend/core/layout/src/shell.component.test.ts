// Validates: Requirements 6.5, 6.6, 7.1, 7.2, 10.1, 10.2, 29.5
import "./test-setup.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Component } from "@angular/core";
import { TestBed, type ComponentFixture } from "@angular/core/testing";
import { Router, provideRouter, type Routes } from "@angular/router";
import { TranslocoService } from "@jsverse/transloco";
import {
  I18N_CATALOG_FETCH,
  provideI18n,
  type CatalogFetch,
} from "@pantryloop/frontend/core/i18n";
import type {
  Membership,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import { expectNoAxeViolations } from "@pantryloop/frontend/shared/testing";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { initAngularTestEnvironment } from "./test-setup.ts";
import {
  provideFeatureRoutes,
  type FeatureRouteConfig,
} from "./feature-route-config.ts";
import { SHELL_LAYOUT_BREAKPOINTS } from "./shell-layout.ts";
import { SHELL_SESSION } from "./shell-session.ts";
import { ShellComponent } from "./shell.component.ts";

// Vitest runs with the project directory as cwd (tools/testing/vitest.config.mjs).
const shellEn = readFileSync(
  join(process.cwd(), "../i18n/src/assets/i18n/shell/en.json"),
  "utf8",
);

const CATALOGS: Readonly<Record<string, string>> = {
  "shell/en": shellEn,
  "shell/gu": JSON.stringify({ skipToContent: "મુખ્ય સામગ્રી પર જાઓ" }),
  "donor/en": JSON.stringify({ title: "Donor home", nav: "Donor" }),
  "ngo/en": JSON.stringify({ title: "NGO home", nav: "NGO" }),
  "admin/en": JSON.stringify({ title: "Admin home", nav: "Admin" }),
  "about/en": JSON.stringify({ title: "About", nav: "About" }),
};

const catalogFetch: CatalogFetch = (url) => {
  const match = /assets\/i18n\/(.+)\.json$/.exec(url);
  const body = match?.[1] === undefined ? undefined : CATALOGS[match[1]];
  return Promise.resolve(
    body === undefined
      ? new Response("{}", { status: 404 })
      : new Response(body, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
  );
};

const loadChildren = (): Promise<never[]> => Promise.resolve([]);
const feature = (
  path: string,
  order: number,
  over: Partial<FeatureRouteConfig> = {},
): FeatureRouteConfig => ({
  path,
  titleKey: `${path}.title`,
  navLabelKey: `${path}.nav`,
  iconToken: path,
  order,
  loadChildren,
  ...over,
});

const FEATURES: readonly FeatureRouteConfig[] = [
  feature("donor", 10, { roles: ["DONOR_ADMIN", "DONOR_STAFF"] }),
  feature("ngo", 20, {
    roles: ["NGO_ADMIN"],
    requiresActiveOrganization: true,
  }),
  feature("admin", 30, { roles: ["PLATFORM_ADMIN"] }),
  feature("about", 40),
  feature("secret", 50, { showInNavigation: false }),
];

const member = (over: Partial<Membership> = {}): Membership => ({
  organizationId: "org-1",
  organizationType: "DONOR",
  role: "DONOR_ADMIN",
  organizationStatus: "VERIFIED",
  ...over,
});
const contextOf = (...memberships: Membership[]): RequestContext => ({
  userId: "user-1",
  memberships,
  ...(memberships[0] !== undefined && {
    activeOrganizationId: memberships[0].organizationId,
  }),
});

@Component({ standalone: true, template: `<p class="pl-test-page">page</p>` })
class PageComponent {}

const ROUTES: Routes = [
  { path: "", component: PageComponent, data: { titleKey: "shell.appName" } },
  {
    path: "donor",
    component: PageComponent,
    data: { titleKey: "donor.title" },
  },
  { path: "ngo", component: PageComponent, data: { titleKey: "ngo.title" } },
  { path: "plain", component: PageComponent },
];

interface Setup {
  readonly fixture: ComponentFixture<ShellComponent>;
  readonly root: HTMLElement;
  readonly router: Router;
  readonly context: BehaviorSubject<RequestContext | null>;
}

/** Lets router, catalog loads and signal-driven rendering finish. */
async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
}

async function setup(
  context: RequestContext | null = contextOf(member()),
  routes: Routes = ROUTES,
): Promise<Setup> {
  const subject = new BehaviorSubject<RequestContext | null>(context);
  TestBed.configureTestingModule({
    providers: [
      provideRouter(routes),
      provideI18n({ production: true }),
      { provide: I18N_CATALOG_FETCH, useValue: catalogFetch },
      provideFeatureRoutes(...FEATURES),
      {
        provide: SHELL_SESSION,
        useValue: {
          context: subject.asObservable(),
          activeOrganization: new BehaviorSubject<Membership | null>(null),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(ShellComponent);
  await settle(fixture);
  return {
    fixture,
    root: fixture.nativeElement as HTMLElement,
    router: TestBed.inject(Router),
    context: subject,
  };
}

async function go(s: Setup, url: string): Promise<void> {
  await s.router.navigateByUrl(url);
  await settle(s.fixture);
}

const navLabels = (root: HTMLElement): string[] =>
  Array.from(root.querySelectorAll(".pl-shell__nav-label")).map(
    (el) => el.textContent?.trim() ?? "",
  );
const heading = (root: HTMLElement): HTMLElement =>
  root.querySelector("main h1") as HTMLElement;
const live = (root: HTMLElement): string =>
  root.querySelector(".pl-shell__live")?.textContent?.trim() ?? "";

const FOCUSABLE =
  'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

describe("Shell structure and keyboard order (Requirements 10.1, 10.2)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    document.title = "";
  });

  test("has banner, navigation, main and contentinfo landmarks and passes axe", async () => {
    const { root } = await setup();
    expect(root.querySelectorAll("header")).toHaveLength(1);
    expect(root.querySelectorAll("main")).toHaveLength(1);
    expect(root.querySelectorAll("footer")).toHaveLength(1);
    const nav = root.querySelector("nav");
    expect(nav?.getAttribute("aria-label")).toBe("Main navigation");
    expect(root.querySelector("main")?.id).toBe("pl-shell-main");
    expect(root.querySelector("router-outlet")?.parentElement?.tagName).toBe(
      "MAIN",
    );
    await expectNoAxeViolations(root);
  });

  test("the skip link is the first focusable element in document order", async () => {
    const { root } = await setup();
    const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = focusable[0];
    expect(first?.classList.contains("pl-shell__skip")).toBe(true);
    expect(first?.textContent?.trim()).toBe("Skip to main content");
    expect(first?.getAttribute("href")).toBe("#pl-shell-main");
    // Header, navigation and main follow in that order.
    const order = focusable.map(
      (el) => el.closest("header, nav, main")?.tagName,
    );
    expect(order.filter((t) => t !== undefined)).toEqual(
      [...order.filter((t) => t !== undefined)].sort(
        (a, b) =>
          ["HEADER", "NAV", "MAIN"].indexOf(a ?? "") -
          ["HEADER", "NAV", "MAIN"].indexOf(b ?? ""),
      ),
    );
  });

  test("activating the skip link focuses main and leaves the URL alone", async () => {
    const s = await setup();
    const skip = s.root.querySelector<HTMLAnchorElement>(".pl-shell__skip");
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    skip?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(s.root.querySelector("main"));
    expect(s.router.url).toBe("/");
  });

  test("extension slots project header actions, banner and footer content", async () => {
    @Component({
      standalone: true,
      imports: [ShellComponent],
      template: `
        <pl-shell>
          <button plShellHeaderActions type="button" class="slot-actions">
            a
          </button>
          <div plShellBanner class="slot-banner">b</div>
          <span plShellFooter class="slot-footer">f</span>
        </pl-shell>
      `,
    })
    class HostComponent {}
    TestBed.configureTestingModule({
      providers: [
        provideRouter(ROUTES),
        provideI18n({ production: true }),
        { provide: I18N_CATALOG_FETCH, useValue: catalogFetch },
        {
          provide: SHELL_SESSION,
          useValue: {
            context: new BehaviorSubject<RequestContext | null>(null),
            activeOrganization: new BehaviorSubject<Membership | null>(null),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(HostComponent);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector("header .slot-actions")).not.toBeNull();
    expect(root.querySelector("header .slot-banner")).not.toBeNull();
    expect(root.querySelector("footer .slot-footer")).not.toBeNull();
  });
});

describe("Shell navigation (Requirement 7.2)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  test("lists registered features the session may access, in order, with translated labels", async () => {
    const { root } = await setup();
    expect(navLabels(root)).toEqual(["Donor", "About"]);
    const hrefs = Array.from(root.querySelectorAll("nav a")).map((a) =>
      a.getAttribute("href"),
    );
    expect(hrefs).toEqual(["/donor", "/about"]);
  });

  test("filters by role and active organization status, and reacts to context changes", async () => {
    const s = await setup(
      contextOf(
        member({
          organizationId: "ngo-1",
          organizationType: "NGO",
          role: "NGO_ADMIN",
        }),
      ),
    );
    expect(navLabels(s.root)).toEqual(["NGO", "About"]);

    s.context.next(
      contextOf(
        member({
          organizationId: "ngo-1",
          organizationType: "NGO",
          role: "NGO_ADMIN",
          organizationStatus: "SUSPENDED",
        }),
      ),
    );
    await settle(s.fixture);
    expect(navLabels(s.root)).toEqual(["About"]);

    s.context.next(
      contextOf(member({ organizationId: "p", role: "PLATFORM_ADMIN" })),
    );
    await settle(s.fixture);
    expect(navLabels(s.root)).toEqual(["Admin", "About"]);

    s.context.next(null);
    await settle(s.fixture);
    expect(navLabels(s.root)).toEqual([]);
  });

  test("marks the link of the current page with aria-current", async () => {
    const s = await setup();
    await go(s, "/donor");
    const current = s.root.querySelectorAll('nav [aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute("href")).toBe("/donor");
  });
});

describe("Shell title, focus and announcement (Requirements 6.5, 6.6, 29.5)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    document.title = "";
  });

  test("the first navigation sets the title and does not take focus", async () => {
    const s = await setup();
    await go(s, "/");
    expect(document.title).toBe("PantryLoop");
    expect(heading(s.root).textContent?.trim()).toBe("PantryLoop");
    expect(document.activeElement).not.toBe(heading(s.root));
    expect(live(s.root)).toBe("");
  });

  test("a route change sets the translated title, focuses the main heading and announces the title", async () => {
    const s = await setup();
    await go(s, "/");
    await go(s, "/donor");
    expect(document.title).toBe("Donor home | PantryLoop");
    expect(heading(s.root).textContent?.trim()).toBe("Donor home");
    expect(document.activeElement).toBe(heading(s.root));
    expect(live(s.root)).toBe("Donor home");
    const region = s.root.querySelector(".pl-shell__live");
    expect(region?.getAttribute("role")).toBe("status");
    expect(region?.getAttribute("aria-live")).toBe("polite");

    await go(s, "/ngo");
    expect(document.title).toBe("NGO home | PantryLoop");
    expect(document.activeElement).toBe(heading(s.root));
    expect(live(s.root)).toBe("NGO home");
  });

  test("a route without a title key falls back to the application name", async () => {
    const s = await setup();
    await go(s, "/donor");
    await go(s, "/plain");
    expect(document.title).toBe("PantryLoop");
    expect(heading(s.root).textContent?.trim()).toBe("PantryLoop");
    expect(document.activeElement).toBe(heading(s.root));
  });

  test("a query-only change keeps focus where the user is", async () => {
    const s = await setup();
    await go(s, "/");
    await go(s, "/donor");
    const link = s.root.querySelector<HTMLAnchorElement>("nav a");
    link?.focus();
    await go(s, "/donor?page=2");
    expect(document.activeElement).toBe(link);
  });

  test("the title follows a language change", async () => {
    const s = await setup();
    await go(s, "/donor");
    TestBed.inject(TranslocoService).setActiveLang("gu");
    await settle(s.fixture);
    // The Gujarati catalog is partial, so text falls back to English and the title stays valid.
    expect(document.title).toBe("Donor home | PantryLoop");
    expect(document.documentElement.lang).toBe("gu");
  });

  test("the title and the announcement contain only the translated key, never URL data", async () => {
    const s = await setup();
    await go(s, "/");
    await go(s, "/donor?token=secret-value#frag");
    expect(document.title).not.toContain("secret-value");
    expect(live(s.root)).not.toContain("secret-value");
    expect(s.root.textContent).not.toContain("secret-value");
  });
});

describe("Shell header and loading state", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  test("shows the language selector only when several locales are enabled", async () => {
    const s = await setup();
    expect(s.root.querySelector("select")).toBeNull();

    s.fixture.componentRef.setInput("enabledLocales", ["en", "gu", "fr"]);
    await settle(s.fixture);
    const select = s.root.querySelector<HTMLSelectElement>("select");
    expect(select).not.toBeNull();
    expect(
      Array.from(select?.options ?? []).map((o) => o.textContent?.trim()),
    ).toEqual(["English", "ગુજરાતી"]);
    expect(
      s.root.querySelector(".pl-shell__language-label")?.textContent?.trim(),
    ).toBe("Language");
    await expectNoAxeViolations(s.root);

    if (select !== null) {
      select.value = "gu";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await settle(s.fixture);
    expect(TestBed.inject(TranslocoService).getActiveLang()).toBe("gu");
    expect(s.root.querySelector(".pl-shell__skip")?.textContent?.trim()).toBe(
      "મુખ્ય સામગ્રી પર જાઓ",
    );
  });

  test("shows a notification count with a plural message, and nothing without one", async () => {
    const s = await setup();
    expect(s.root.querySelector(".pl-shell__notifications")).toBeNull();
    s.fixture.componentRef.setInput("notificationCount", 3);
    await settle(s.fixture);
    expect(
      s.root.querySelector(".pl-shell__notifications")?.textContent?.trim(),
    ).toBe("3 notifications");
    s.fixture.componentRef.setInput("notificationCount", 1);
    await settle(s.fixture);
    expect(
      s.root.querySelector(".pl-shell__notifications")?.textContent?.trim(),
    ).toBe("1 notification");
    s.fixture.componentRef.setInput("notificationCount", null);
    await settle(s.fixture);
    expect(s.root.querySelector(".pl-shell__notifications")).toBeNull();
  });

  test("shows a loading status and aria-busy while a navigation is pending", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<boolean>((resolve) => {
      release = () => {
        resolve(true);
      };
    });
    const s = await setup(contextOf(member()), [
      ...ROUTES,
      {
        path: "slow",
        component: PageComponent,
        canActivate: [() => gate],
      },
    ]);
    const pending = s.router.navigateByUrl("/slow");
    await vi.waitFor(() => {
      s.fixture.detectChanges();
      expect(
        s.root.querySelector(".pl-shell__loading")?.textContent?.trim(),
      ).toBe("Loading");
    });
    expect(s.root.querySelector("main")?.getAttribute("aria-busy")).toBe(
      "true",
    );
    release();
    await pending;
    await settle(s.fixture);
    expect(s.root.querySelector(".pl-shell__loading")).toBeNull();
    expect(s.root.querySelector("main")?.hasAttribute("aria-busy")).toBe(false);
  });
});

describe("Shell stylesheet (Requirement 7.1)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  test("media queries use the Design_Token breakpoints and no literal colors appear", async () => {
    await setup();
    const css = Array.from(document.querySelectorAll("style"))
      .map((s) => s.textContent ?? "")
      .join("\n");
    const widths = Array.from(
      css.matchAll(/@media \(min-width:\s*(\d+)px\)/g),
      (m) => Number(m[1]),
    ).sort((a, b) => a - b);
    expect(widths).toEqual(Object.values(SHELL_LAYOUT_BREAKPOINTS));
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    expect(css).toContain("background: var(--pl-color-surface-alt)");
    expect(css).toContain("border-radius: var(--pl-radius-lg)");
    expect(css).toContain("box-shadow: var(--pl-elevation-1)");
  });
});
