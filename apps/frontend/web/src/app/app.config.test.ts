import { ApplicationInitStatus, reflectComponentType } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { I18N_CATALOG_FETCH } from "@pantryloop/frontend/core/i18n";
import { afterEach, beforeAll, expect, test } from "vitest";
import { initAngularTestEnvironment } from "../test-setup.ts";
import { diskCatalogFetch } from "../test-support/disk-catalog-fetch.ts";
import { AppComponent } from "./app.component.ts";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import {
  API_ACCESS_TOKEN_SOURCE,
  API_CLIENT,
  API_CLIENT_PLATFORM,
  API_REQUEST_CONTEXT,
  API_RUNTIME_CONFIG,
  API_TOKEN_REFRESHER,
} from "@pantryloop/frontend/core/api";
import {
  AUTH_ADAPTER,
  AUTH_CONFIG,
  AUTH_ROUTES,
  assertValidAuthConfig,
} from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { SHELL_SESSION } from "@pantryloop/frontend/core/layout";
import { RUNTIME_CONFIG } from "../bootstrap/runtime-config.token.ts";
import { createAppConfig } from "./app.config.ts";
import { APP_AUTH_CONFIG } from "./auth/provide-app-auth.ts";

const runtimeConfig: RuntimeConfig = {
  apiBaseUrl: "https://api.example.test",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en", "gu"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
};

beforeAll(() => {
  initAngularTestEnvironment();
});

afterEach(() => {
  TestBed.resetTestingModule();
});

function configure(): void {
  TestBed.configureTestingModule({
    providers: [
      ...(createAppConfig(runtimeConfig).providers ?? []),
      { provide: I18N_CATALOG_FETCH, useValue: diskCatalogFetch },
    ],
  });
}

test("the router has one top-level layout route with the not-found route last", () => {
  configure();
  const routes = TestBed.inject(Router).config;
  expect(routes).toHaveLength(1);
  expect(routes[0]?.path).toBe("");
  expect(routes[0]?.children?.at(-1)?.path).toBe("**");
});

// OnPush is enforced by the `prefer-on-push-component-change-detection` lint rule.
test("the root component hosts the layout route, which renders the Shell with a router outlet", async () => {
  configure();
  const mirror = reflectComponentType(AppComponent);
  expect(mirror?.isStandalone).toBe(true);
  // bootstrapApplication waits for the async platform-adapter initializer; TestBed must be told to.
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(AppComponent);
  // An unknown URL needs no session, so it does not wait for the adapter to settle.
  await TestBed.inject(Router).navigateByUrl("/no-such-page");
  await fixture.whenStable();
  const host = fixture.nativeElement as HTMLElement;
  expect(host.querySelector("pl-shell-layout pl-shell")).not.toBeNull();
  expect(host.querySelector("pl-shell router-outlet")).not.toBeNull();
  expect(host.querySelector("pl-not-found-page")).not.toBeNull();
});

test("RuntimeConfig is provided and bound to the API client settings", () => {
  configure();
  expect(TestBed.inject(RUNTIME_CONFIG)).toEqual(runtimeConfig);
  expect(TestBed.inject(API_RUNTIME_CONFIG).apiBaseUrl).toBe(
    runtimeConfig.apiBaseUrl,
  );
});

// Validates: Requirement 15.1
test("bootstrap restores the session before the application starts, so a reload re-authenticates", async () => {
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
  TestBed.configureTestingModule({
    providers: [
      ...(createAppConfig(runtimeConfig).providers ?? []),
      { provide: I18N_CATALOG_FETCH, useValue: diskCatalogFetch },
      { provide: AUTH_ADAPTER, useValue: adapter },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  expect(adapter.calls).toContain("restoreSession");
  expect(adapter.currentState).toBe("authenticated");
  await TestBed.inject(Router).navigateByUrl("/");
  expect(TestBed.inject(Router).url).not.toBe("/login");
});

test("bootstrap completes when there is no session to restore", async () => {
  const adapter = createFakeAuthAdapter();
  TestBed.configureTestingModule({
    providers: [
      ...(createAppConfig(runtimeConfig).providers ?? []),
      { provide: I18N_CATALOG_FETCH, useValue: diskCatalogFetch },
      { provide: AUTH_ADAPTER, useValue: adapter },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  expect(adapter.currentState).toBe("unauthenticated");
});

test("authentication is composed: one adapter serves the Shell, the API client and the refresher", async () => {
  configure();
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const adapter = TestBed.inject(AUTH_ADAPTER);
  expect(TestBed.inject(SHELL_SESSION)).toBe(adapter);
  expect(TestBed.inject(API_ACCESS_TOKEN_SOURCE)).toBe(adapter);
  expect(TestBed.inject(API_CLIENT_PLATFORM)).toBe("web");
  expect(TestBed.inject(AUTH_ROUTES)).toEqual({
    login: "/login",
    home: "/",
    forbidden: "/forbidden",
  });
  expect(TestBed.inject(AUTH_CONFIG)).toEqual(APP_AUTH_CONFIG);
  expect(() => assertValidAuthConfig(APP_AUTH_CONFIG)).not.toThrow();
  // No session yet, so no token, no organization and nothing to refresh.
  expect(await adapter.getAccessToken()).toBeNull();
  expect(TestBed.inject(API_REQUEST_CONTEXT).getLocale()).toBe("en");
  expect(
    TestBed.inject(API_REQUEST_CONTEXT).getActiveOrganizationId(),
  ).toBeNull();
  expect(await TestBed.inject(API_TOKEN_REFRESHER).refresh()).toBe(false);
  expect(TestBed.inject(API_CLIENT)).toBeDefined();
});
