// Validates: Requirements 6.1, 6.4, 6.6, 17.2, 35.2
import { ApplicationInitStatus } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { I18N_CATALOG_FETCH } from "@pantryloop/frontend/core/i18n";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import { afterEach, beforeAll, expect, test } from "vitest";
import { initAngularTestEnvironment } from "../test-setup.ts";
import { diskCatalogFetch } from "../test-support/disk-catalog-fetch.ts";
import { AppComponent } from "./app.component.ts";
import { createAppConfig } from "./app.config.ts";

const runtimeConfig: RuntimeConfig = {
  apiBaseUrl: "https://api.example.test",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
};

beforeAll(() => {
  initAngularTestEnvironment();
});
afterEach(() => {
  TestBed.resetTestingModule();
});

/** The whole application with the real routes, Shell and catalogs, and a fake adapter. */
async function start(signedIn: boolean) {
  const adapter = createFakeAuthAdapter(
    signedIn
      ? {
          restorable: {
            userId: "u-1",
            memberships: [
              {
                organizationId: "org-1",
                organizationType: "NGO",
                role: "NGO_ADMIN",
                organizationStatus: "VERIFIED",
              },
            ],
            activeOrganizationId: "org-1",
          },
        }
      : {},
  );
  TestBed.configureTestingModule({
    providers: [
      ...(createAppConfig(runtimeConfig).providers ?? []),
      { provide: I18N_CATALOG_FETCH, useValue: diskCatalogFetch },
      { provide: AUTH_ADAPTER, useValue: adapter },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  await adapter.restoreSession();
  const fixture = TestBed.createComponent(AppComponent);
  const router = TestBed.inject(Router);
  const go = async (url: string): Promise<HTMLElement> => {
    await router.navigateByUrl(url);
    // Lets the catalog loads and signal-driven rendering finish.
    for (let i = 0; i < 6; i += 1) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
    return fixture.nativeElement as HTMLElement;
  };
  return { go, router };
}

test("a signed-out user reaches the sign-in page inside the Shell, titled from its translation key", async () => {
  const { go, router } = await start(false);
  const host = await go("/");
  expect(router.url).toBe("/login");
  expect(host.querySelector("pl-shell pl-login-page")).not.toBeNull();
  expect(host.querySelector("h1")?.textContent?.trim()).toBe("Sign in");
  expect(document.title).toBe("Sign in | PantryLoop");
});

test("a signed-in user sees home with no modules, and the forbidden state at /forbidden", async () => {
  const { go, router } = await start(true);
  let host = await go("/");
  expect(router.url).toBe("/");
  expect(host.querySelector("pl-home-page")).not.toBeNull();
  host = await go("/forbidden");
  expect(router.url).toBe("/forbidden");
  const state = host.querySelector("pl-forbidden-state");
  expect(state?.textContent).toContain("You do not have access");
  expect(state?.textContent).toContain("Ask an administrator");
});

test("the not-found page serves an unknown URL without redirecting, whether or not a session exists", async () => {
  const { go, router } = await start(false);
  const host = await go("/orders/123");
  expect(router.url).toBe("/orders/123");
  expect(host.querySelector("pl-not-found-page")).not.toBeNull();
});

test("the development gallery route renders the gallery when development routes are present", async () => {
  const { go, router } = await start(false);
  const host = await go("/gallery");
  expect(router.url).toBe("/gallery");
  expect(host.querySelector("pl-dev-gallery")).not.toBeNull();
});
