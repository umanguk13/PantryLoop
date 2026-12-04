// Validates: Requirements 16.9
import { ApplicationInitStatus } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { I18N_CATALOG_FETCH } from "@pantryloop/frontend/core/i18n";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import { afterEach, beforeAll, expect, test } from "vitest";
import { initAngularTestEnvironment } from "../../test-setup.ts";
import { diskCatalogFetch } from "../../test-support/disk-catalog-fetch.ts";
import { AppComponent } from "../app.component.ts";
import { createAppConfig } from "../app.config.ts";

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

async function start(failLogout: boolean) {
  const adapter = createFakeAuthAdapter({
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
  });
  if (failLogout) {
    // The real adapter clears local state even when the Gateway call fails. The fake mirrors
    // that, so a rejecting call here also proves the button does not depend on the call's outcome.
    const clear = adapter.logout.bind(adapter);
    adapter.logout = async () => {
      await clear();
      throw new Error("network down");
    };
  }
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
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i += 1) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
  };
  await router.navigateByUrl("/");
  await settle();
  return {
    adapter,
    router,
    settle,
    host: fixture.nativeElement as HTMLElement,
  };
}

function button(host: HTMLElement): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>("button.pl-sign-out");
}

test("sign-out clears the session and navigates to login", async () => {
  const { adapter, router, settle, host } = await start(false);
  expect(button(host)?.textContent?.trim()).toBe("Sign out");
  button(host)?.click();
  await settle();
  expect(adapter.calls).toContain("logout");
  expect(adapter.currentContext).toBeNull();
  expect(adapter.currentState).toBe("unauthenticated");
  expect(router.url).toBe("/login");
  expect(button(host)).toBeNull();
});

test("a failed logout call still clears state and navigates to login", async () => {
  const { adapter, router, settle, host } = await start(true);
  button(host)?.click();
  await settle();
  expect(adapter.currentContext).toBeNull();
  expect(await adapter.getAccessToken()).toBeNull();
  expect(router.url).toBe("/login");
  expect(button(host)).toBeNull();
});

test("the sign-out button is absent for a signed-out user", async () => {
  TestBed.configureTestingModule({
    providers: [
      ...(createAppConfig(runtimeConfig).providers ?? []),
      { provide: I18N_CATALOG_FETCH, useValue: diskCatalogFetch },
      { provide: AUTH_ADAPTER, useValue: createFakeAuthAdapter({}) },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(AppComponent);
  await TestBed.inject(Router).navigateByUrl("/");
  await fixture.whenStable();
  fixture.detectChanges();
  expect(button(fixture.nativeElement as HTMLElement)).toBeNull();
});
