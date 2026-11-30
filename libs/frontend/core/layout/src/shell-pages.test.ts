// Validates: Requirements 6.2, 6.4
import "./test-setup.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TestBed, type ComponentFixture } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import {
  I18N_CATALOG_FETCH,
  provideI18n,
  type CatalogFetch,
} from "@pantryloop/frontend/core/i18n";
import type {
  Membership,
  PlatformRole,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import { expectNoAxeViolations } from "@pantryloop/frontend/shared/testing";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { initAngularTestEnvironment } from "./test-setup.ts";
import {
  provideFeatureRoutes,
  type FeatureRouteConfig,
} from "./feature-route-config.ts";
import { HomePageComponent, homeAudience } from "./home-page.component.ts";
import { NotFoundPageComponent } from "./not-found-page.component.ts";
import { SHELL_SESSION } from "./shell-session.ts";
import { shellBaseRoutes } from "./shell-routes.ts";

const shellEn = readFileSync(
  join(process.cwd(), "../i18n/src/assets/i18n/shell/en.json"),
  "utf8",
);
const SHELL = JSON.parse(shellEn.replace(/^\uFEFF/, "")) as Record<
  string,
  string
>;

const CATALOGS: Readonly<Record<string, string>> = {
  "shell/en": shellEn,
  "donor/en": JSON.stringify({ nav: "Donor area" }),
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

const member = (role: PlatformRole): Membership => ({
  organizationId: "org-1",
  organizationType: "DONOR",
  role,
  organizationStatus: "VERIFIED",
});
const contextOf = (role: PlatformRole): RequestContext => ({
  userId: "user-1",
  memberships: [member(role)],
  activeOrganizationId: "org-1",
});

const donorFeature: FeatureRouteConfig = {
  path: "donor",
  titleKey: "donor.title",
  navLabelKey: "donor.nav",
  iconToken: "donor",
  order: 10,
  roles: ["DONOR_ADMIN"],
  loadChildren: () => Promise.resolve([]),
};

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
}

async function render<T>(
  component: new () => T,
  context: RequestContext | null,
  features: readonly FeatureRouteConfig[] = [],
): Promise<HTMLElement> {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      provideI18n({ production: true }),
      { provide: I18N_CATALOG_FETCH, useValue: catalogFetch },
      provideFeatureRoutes(...features),
      {
        provide: SHELL_SESSION,
        useValue: {
          context: new BehaviorSubject<RequestContext | null>(context),
          activeOrganization: new BehaviorSubject<Membership | null>(null),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(component);
  await settle(fixture);
  return fixture.nativeElement as HTMLElement;
}

const text = (root: HTMLElement, selector: string): string =>
  root.querySelector(selector)?.textContent?.trim() ?? "";

describe("shell pages", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  test("home page without features says no modules are enabled and passes axe", async () => {
    const root = await render(HomePageComponent, contextOf("DONOR_ADMIN"));
    expect(text(root, ".pl-home__empty")).toBe(SHELL["homeNoModules"]);
    expect(root.querySelector("ul")).toBeNull();
    expect(root.querySelector("h1")).toBeNull();
    expect(root.querySelector("h2")).not.toBeNull();
    await expectNoAxeViolations(root);
  });

  test("home page shows no-modules text without a session", async () => {
    const root = await render(HomePageComponent, null);
    expect(text(root, "h2")).toBe(SHELL["homeHeadingDefault"]);
    expect(text(root, ".pl-home__empty")).toBe(SHELL["homeNoModules"]);
  });

  test.each([
    ["PLATFORM_ADMIN", "Admin"],
    ["DONOR_ADMIN", "Donor"],
    ["DONOR_STAFF", "Donor"],
    ["NGO_ADMIN", "Ngo"],
    ["NGO_STAFF", "Ngo"],
    ["DELIVERY_ADMIN", "Delivery"],
    ["DELIVERY_OPERATOR", "Delivery"],
  ] as const)("role %s gets the %s wording", async (role, name) => {
    const root = await render(HomePageComponent, contextOf(role));
    expect(text(root, "h2")).toBe(SHELL[`homeHeading${name}`]);
    expect(text(root, ".pl-home__description")).toBe(
      SHELL[`homeDescription${name}`],
    );
  });

  test("home page links only to registered areas the role may access", async () => {
    const allowed = await render(HomePageComponent, contextOf("DONOR_ADMIN"), [
      donorFeature,
    ]);
    const links = Array.from(allowed.querySelectorAll("a.pl-home__link"));
    expect(links.map((a) => a.textContent?.trim())).toEqual(["Donor area"]);
    expect(links[0]?.getAttribute("href")).toBe("/donor");
    expect(allowed.querySelector(".pl-home__empty")).toBeNull();
    await expectNoAxeViolations(allowed);
    TestBed.resetTestingModule();

    const denied = await render(HomePageComponent, contextOf("NGO_ADMIN"), [
      donorFeature,
    ]);
    expect(denied.querySelector("a.pl-home__link")).toBeNull();
    expect(text(denied, ".pl-home__empty")).toBe(SHELL["homeNoModules"]);
  });

  test("homeAudience groups roles and defaults without a context", () => {
    expect(homeAudience(null)).toBe("default");
    expect(homeAudience(contextOf("DELIVERY_OPERATOR"))).toBe("delivery");
  });

  test("not-found page offers a home link and passes axe", async () => {
    const root = await render(NotFoundPageComponent, contextOf("DONOR_ADMIN"));
    expect(text(root, "h2")).toBe(SHELL["notFoundHeading"]);
    expect(root.querySelector("h1")).toBeNull();
    const link = root.querySelector("a");
    expect(link?.getAttribute("href")).toBe("/");
    expect(link?.textContent?.trim()).toBe(SHELL["notFoundHomeLink"]);
    await expectNoAxeViolations(root);
  });

  test("any unknown URL renders identical output and never echoes the path", async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(shellBaseRoutes()),
        provideI18n({ production: true }),
        { provide: I18N_CATALOG_FETCH, useValue: catalogFetch },
        {
          provide: SHELL_SESSION,
          useValue: {
            context: new BehaviorSubject<RequestContext | null>(
              contextOf("DONOR_ADMIN"),
            ),
            activeOrganization: new BehaviorSubject<Membership | null>(null),
          },
        },
      ],
    });
    const router = TestBed.inject(Router);
    const outputs: string[] = [];
    for (const url of [
      "/does-not-exist",
      "/admin/organizations/secret-id-42",
      "/donor/reservations/abc",
    ]) {
      await router.navigateByUrl(url);
      const fixture = TestBed.createComponent(NotFoundPageComponent);
      await settle(fixture);
      outputs.push((fixture.nativeElement as HTMLElement).innerHTML);
      expect(outputs.at(-1)).not.toContain("secret-id-42");
      expect(
        router.routerState.snapshot.root.firstChild?.data["titleKey"],
      ).toBe("shell.notFoundTitle");
    }
    expect(new Set(outputs).size).toBe(1);
  });

  test("shellBaseRoutes keeps not-found last and home first", () => {
    const base = shellBaseRoutes();
    expect(base.map((r) => r.path)).toEqual(["", "**"]);
    expect(base[0]?.data?.["titleKey"]).toBe("shell.homeTitle");
    const withFeature = shellBaseRoutes([{ path: "donor" }]);
    expect(withFeature.map((r) => r.path)).toEqual(["", "donor", "**"]);
  });
});
