// Test-only helpers shared by the Shell component test files (task 25.6). Not exported from index.ts.
import "./test-setup.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ChangeDetectionStrategy,
  Component,
  type Provider,
} from "@angular/core";
import { TestBed, type ComponentFixture } from "@angular/core/testing";
import { Router, provideRouter, type Routes } from "@angular/router";
import {
  I18N_CATALOG_FETCH,
  provideI18n,
  type CatalogFetch,
  type I18nOptions,
} from "@pantryloop/frontend/core/i18n";
import type {
  Membership,
  PlatformRole,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import { BehaviorSubject } from "rxjs";
import {
  provideFeatureRoutes,
  type FeatureRouteConfig,
} from "./feature-route-config.ts";
import { SHELL_SESSION } from "./shell-session.ts";
import { ShellComponent } from "./shell.component.ts";

/** Vitest runs with the project directory as cwd (tools/testing/vitest.config.mjs). */
const i18nFile = (scope: string): string =>
  readFileSync(
    join(process.cwd(), `../i18n/src/assets/i18n/${scope}/en.json`),
    "utf8",
  );

export const SHELL_EN = i18nFile("shell");
export const UI_EN = i18nFile("ui");

export const parseCatalog = (raw: string): Record<string, unknown> =>
  JSON.parse(raw.replace(/^\uFEFF/, "")) as Record<string, unknown>;

/** Looks up a dotted key such as `state.forbidden.title` in the real `ui` catalog. */
export function uiText(dottedKey: string): string {
  let node: unknown = parseCatalog(UI_EN);
  for (const part of dottedKey.split(".")) {
    node = (node as Record<string, unknown> | undefined)?.[part];
  }
  if (typeof node !== "string") throw new Error(`No ui text for ${dottedKey}`);
  return node;
}

export const ALL_ROLES: readonly PlatformRole[] = [
  "PLATFORM_ADMIN",
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
];
export type OrganizationStatus = Membership["organizationStatus"];
export const ALL_STATUSES: readonly OrganizationStatus[] = [
  "PENDING",
  "VERIFIED",
  "REJECTED",
  "SUSPENDED",
];

export const member = (over: Partial<Membership> = {}): Membership => ({
  organizationId: "org-1",
  organizationType: "DONOR",
  role: "DONOR_ADMIN",
  organizationStatus: "VERIFIED",
  ...over,
});
export const contextOf = (...memberships: Membership[]): RequestContext => ({
  userId: "user-1",
  memberships,
  ...(memberships[0] !== undefined && {
    activeOrganizationId: memberships[0].organizationId,
  }),
});

export function catalogFetchFor(
  catalogs: Readonly<Record<string, string>>,
): CatalogFetch {
  return (url) => {
    const match = /assets\/i18n\/(.+)\.json$/.exec(url);
    const body = match?.[1] === undefined ? undefined : catalogs[match[1]];
    return Promise.resolve(
      body === undefined
        ? new Response("{}", { status: 404 })
        : new Response(body, {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
    );
  };
}

/** `title` and `nav` catalog for a feature scope, so nav labels and titles are readable. */
export const featureCatalog = (title: string, nav: string): string =>
  JSON.stringify({ title, nav });

export const loadChildren = (): Promise<never[]> => Promise.resolve([]);
export const feature = (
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

@Component({
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p class="pl-test-page"></p>`,
})
export class PageComponent {}

/** Lets router, catalog loads and signal-driven rendering finish. */
export async function settle(
  fixture: ComponentFixture<unknown>,
): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
}

export interface ShellSetup {
  readonly fixture: ComponentFixture<ShellComponent>;
  readonly root: HTMLElement;
  readonly router: Router;
  readonly context: BehaviorSubject<RequestContext | null>;
}

export interface ShellSetupOptions {
  readonly context?: RequestContext | null;
  readonly routes?: Routes;
  readonly features?: readonly FeatureRouteConfig[];
  readonly catalogs?: Readonly<Record<string, string>>;
  readonly i18n?: I18nOptions;
  readonly extraProviders?: readonly Provider[];
}

export async function setupShell(
  options: ShellSetupOptions = {},
): Promise<ShellSetup> {
  const subject = new BehaviorSubject<RequestContext | null>(
    options.context === undefined ? contextOf(member()) : options.context,
  );
  TestBed.configureTestingModule({
    providers: [
      provideRouter(options.routes ?? []),
      provideI18n(options.i18n ?? { production: true }),
      {
        provide: I18N_CATALOG_FETCH,
        useValue: catalogFetchFor({
          "shell/en": SHELL_EN,
          "ui/en": UI_EN,
          ...options.catalogs,
        }),
      },
      provideFeatureRoutes(...(options.features ?? [])),
      {
        provide: SHELL_SESSION,
        useValue: {
          context: subject.asObservable(),
          activeOrganization: new BehaviorSubject<Membership | null>(null),
        },
      },
      ...(options.extraProviders ?? []),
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

export async function go(s: ShellSetup, url: string): Promise<void> {
  await s.router.navigateByUrl(url);
  await settle(s.fixture);
}

export const navLabels = (root: HTMLElement): string[] =>
  Array.from(root.querySelectorAll(".pl-shell__nav-label")).map(
    (el) => el.textContent?.trim() ?? "",
  );
export const heading = (root: HTMLElement): HTMLElement =>
  root.querySelector("main h1") as HTMLElement;
export const live = (root: HTMLElement): string =>
  root.querySelector(".pl-shell__live")?.textContent?.trim() ?? "";
