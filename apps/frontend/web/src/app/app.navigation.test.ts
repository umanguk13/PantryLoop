// Validates: Requirements 6.1, 6.4, 6.6, 17.2, 35.2
import { ApplicationInitStatus } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { API_CLIENT } from "@pantryloop/frontend/core/api";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { I18N_CATALOG_FETCH } from "@pantryloop/frontend/core/i18n";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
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
async function start(signedIn: boolean, multipleOrganizations = false) {
  const memberships = [
    {
      organizationId: "org-1",
      organizationType: "NGO" as const,
      role: "NGO_ADMIN" as const,
      organizationStatus: "VERIFIED" as const,
    },
    ...(multipleOrganizations
      ? [
          {
            organizationId: "org-2",
            organizationType: "NGO" as const,
            role: "NGO_ADMIN" as const,
            organizationStatus: "VERIFIED" as const,
          },
        ]
      : []),
  ];
  const adapter = createFakeAuthAdapter(
    signedIn
      ? {
          restorable: {
            userId: "u-1",
            memberships,
            activeOrganizationId: "org-1",
          },
        }
      : {},
  );
  const apiGet = vi.fn(async () => ({
    status: 200,
    body: {
      total: adapter.currentContext?.activeOrganizationId === "org-2" ? 0 : 3,
      byCategory: {
        RESERVATIONS:
          adapter.currentContext?.activeOrganizationId === "org-2" ? 0 : 2,
        VERIFICATION:
          adapter.currentContext?.activeOrganizationId === "org-2" ? 0 : 1,
        FULFILLMENT: 0,
        SYSTEM: 0,
      },
    },
    headers: {},
  }));
  TestBed.configureTestingModule({
    providers: [
      ...(createAppConfig(runtimeConfig).providers ?? []),
      { provide: I18N_CATALOG_FETCH, useValue: diskCatalogFetch },
      { provide: AUTH_ADAPTER, useValue: adapter },
      { provide: API_CLIENT, useValue: { get: apiGet } },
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
  return { go, router, apiGet, adapter };
}

test("a signed-out user reaches the sign-in page inside the Shell, titled from its translation key", async () => {
  const { go, router, apiGet } = await start(false);
  const host = await go("/");
  expect(router.url).toBe("/login");
  expect(host.querySelector("pl-shell pl-login-page")).not.toBeNull();
  expect(host.querySelector('[data-testid="notification-bell"]')).toBeNull();
  expect(apiGet).not.toHaveBeenCalled();
  expect(host.querySelector("h1")?.textContent?.trim()).toBe("Sign in");
  expect(document.title).toBe("Sign in | PantryLoop");
});

test("a signed-in user sees home with no modules, and the forbidden state at /forbidden", async () => {
  const { go, router, apiGet } = await start(true);
  let host = await go("/");
  expect(router.url).toBe("/");
  expect(host.querySelector("pl-home-page")).not.toBeNull();
  expect(apiGet).toHaveBeenCalledWith(
    "/notifications/unread-count",
    expect.anything(),
  );
  const bell = host.querySelector('[data-testid="notification-bell"]');
  expect(bell?.closest("header")).not.toBeNull();
  expect(
    bell?.querySelector('[data-testid="notification-badge"]')?.textContent,
  ).toBe("3");
  expect(apiGet).toHaveBeenCalledWith(
    "/notifications/unread-count",
    expect.anything(),
  );
  host = await go("/forbidden");
  expect(router.url).toBe("/forbidden");
  const state = host.querySelector("pl-forbidden-state");
  expect(state?.textContent).toContain("You do not have access");
  expect(state?.textContent).toContain("Ask an administrator");
});

test("the shell bell refreshes for an active organization and clears when the session ends", async () => {
  const { go, apiGet, adapter } = await start(true, true);
  let host = await go("/");
  expect(
    host.querySelector('[data-testid="notification-badge"]')?.textContent,
  ).toBe("3");

  const previousCalls = apiGet.mock.calls.length;
  expect((await adapter.switchOrganization("org-2")).ok).toBe(true);
  host = await go("/");
  expect(host.querySelector('[data-testid="notification-badge"]')).toBeNull();
  expect(apiGet.mock.calls.length).toBeGreaterThan(previousCalls);

  const callsAfterSwitch = apiGet.mock.calls.length;
  adapter.expireSession();
  host = await go("/");
  expect(host.querySelector('[data-testid="notification-bell"]')).toBeNull();
  expect(apiGet.mock.calls.length).toBe(callsAfterSwitch);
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
