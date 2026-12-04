// Validates: Requirements 10.2, 6.4
// Focus management and live-region announcement on route change, beyond shell.component.test.ts:
// repeated changes, fragment-only changes, redirects, a rejected navigation and the not-found route.
import "./test-setup.ts";
import { TestBed } from "@angular/core/testing";
import type { Routes } from "@angular/router";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { initAngularTestEnvironment } from "./test-setup.ts";
import { NotFoundPageComponent } from "./not-found-page.component.ts";
import {
  PageComponent,
  feature,
  featureCatalog,
  go,
  heading,
  live,
  parseCatalog,
  SHELL_EN,
  setupShell,
} from "./shell-test-harness.ts";

const CATALOGS = {
  "donor/en": featureCatalog("Donor home", "Donor"),
  "ngo/en": featureCatalog("NGO home", "NGO"),
};
const FEATURES = [feature("donor", 10), feature("ngo", 20)];
const SHELL = parseCatalog(SHELL_EN) as Record<string, string>;

const ROUTES: Routes = [
  { path: "", component: PageComponent, data: { titleKey: "shell.appName" } },
  {
    path: "donor",
    component: PageComponent,
    data: { titleKey: "donor.title" },
  },
  { path: "ngo", component: PageComponent, data: { titleKey: "ngo.title" } },
  { path: "old", redirectTo: "donor" },
  {
    path: "locked",
    component: PageComponent,
    data: { titleKey: "ngo.title" },
    canActivate: [() => false],
  },
  {
    path: "**",
    component: NotFoundPageComponent,
    data: { titleKey: "shell.notFoundTitle" },
  },
];

const options = { features: FEATURES, catalogs: CATALOGS, routes: ROUTES };

describe("focus and announcement on route change (Requirement 10.2)", () => {
  beforeAll(() => {
    initAngularTestEnvironment();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    document.title = "";
  });

  test("every path change focuses the single h1 and announces its text, also when returning to a page", async () => {
    const s = await setupShell(options);
    await go(s, "/");
    for (const [url, title] of [
      ["/donor", "Donor home"],
      ["/ngo", "NGO home"],
      ["/donor", "Donor home"],
    ] as const) {
      await go(s, url);
      expect(s.root.querySelectorAll("h1")).toHaveLength(1);
      expect(heading(s.root).textContent?.trim(), url).toBe(title);
      expect(document.activeElement, url).toBe(heading(s.root));
      expect(live(s.root), url).toBe(title);
      expect(document.title, url).toBe(`${title} | PantryLoop`);
    }
    // The h1 is programmatically focusable only: it is not part of the Tab order.
    expect(heading(s.root).getAttribute("tabindex")).toBe("-1");
  });

  test("a query-only or fragment-only change moves no focus and announces nothing new", async () => {
    const s = await setupShell(options);
    await go(s, "/");
    await go(s, "/ngo");
    const link = s.root.querySelector<HTMLAnchorElement>("nav a");
    link?.focus();
    const region = s.root.querySelector(".pl-shell__live");
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      seen.push(region?.textContent?.trim() ?? "");
    });
    if (region !== null)
      observer.observe(region, {
        childList: true,
        characterData: true,
        subtree: true,
      });

    await go(s, "/ngo?page=2");
    await go(s, "/ngo?page=3#section");
    await go(s, "/ngo#other");
    observer.disconnect();

    expect(document.activeElement).toBe(link);
    expect(seen).toEqual([]);
    expect(live(s.root)).toBe("NGO home");
    expect(document.title).toBe("NGO home | PantryLoop");
    expect(heading(s.root).textContent?.trim()).toBe("NGO home");
  });

  test("a redirect announces and titles the page it ends on", async () => {
    const s = await setupShell(options);
    await go(s, "/");
    await go(s, "/old");
    expect(s.router.url).toBe("/donor");
    expect(document.title).toBe("Donor home | PantryLoop");
    expect(document.activeElement).toBe(heading(s.root));
    expect(live(s.root)).toBe("Donor home");
  });

  test("a rejected navigation leaves title, focus and announcement as they were", async () => {
    const s = await setupShell(options);
    await go(s, "/");
    await go(s, "/donor");
    const link = s.root.querySelector<HTMLAnchorElement>("nav a");
    link?.focus();
    await go(s, "/locked");
    expect(s.router.url).toBe("/donor");
    expect(document.activeElement).toBe(link);
    expect(live(s.root)).toBe("Donor home");
    expect(document.title).toBe("Donor home | PantryLoop");
    expect(s.root.querySelector(".pl-shell__loading")).toBeNull();
  });

  test("the not-found route gets the same focus and announcement, without echoing the URL", async () => {
    const s = await setupShell(options);
    await go(s, "/");
    await go(s, "/orgs/secret-id-42/reservations");
    expect(document.title).toBe(`${SHELL["notFoundTitle"]} | PantryLoop`);
    expect(heading(s.root).textContent?.trim()).toBe(SHELL["notFoundTitle"]);
    expect(document.activeElement).toBe(heading(s.root));
    expect(live(s.root)).toBe(SHELL["notFoundTitle"]);
    // The page itself starts at h2, so the Shell keeps the only h1.
    expect(s.root.querySelectorAll("h1")).toHaveLength(1);
    expect(s.root.querySelector("main h2")?.textContent?.trim()).toBe(
      SHELL["notFoundHeading"],
    );
    expect(s.root.textContent).not.toContain("secret-id-42");
    expect(document.title).not.toContain("secret-id-42");
  });
});
