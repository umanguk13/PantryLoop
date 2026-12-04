// Validates: Requirements 17.1, 17.2, 17.7, 6.7, 6.8, 16.11
import "@angular/compiler";
import { Component } from "@angular/core";
import { getTestBed, TestBed } from "@angular/core/testing";
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from "@angular/platform-browser/testing";
import { provideRouter, Router, type Routes } from "@angular/router";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import type {
  Membership,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import {
  createFakeAuthAdapter,
  type FakeAuthAdapter,
} from "./testing/fake-auth-adapter.ts";
import { AUTH_ADAPTER } from "./auth-adapter.ts";
import { isSafeReturnRoute, ReturnRouteStore } from "./return-route.ts";
import {
  activeOrganizationGuard,
  guestGuard,
  organizationStatusGuard,
  roleGuard,
  authGuard,
} from "./route-guards.ts";

@Component({ selector: "pl-test-page", template: "" })
class PageComponent {}

function membership(overrides: Partial<Membership> = {}): Membership {
  return {
    organizationId: "org-1",
    organizationType: "NGO",
    role: "NGO_ADMIN",
    organizationStatus: "VERIFIED",
    ...overrides,
  };
}
function context(overrides: Partial<RequestContext> = {}): RequestContext {
  return {
    userId: "u-1",
    memberships: [membership()],
    activeOrganizationId: "org-1",
    ...overrides,
  };
}

const ROUTES: Routes = [
  { path: "login", component: PageComponent, canActivate: [guestGuard] },
  { path: "home", component: PageComponent },
  { path: "forbidden", component: PageComponent },
  { path: "private", component: PageComponent, canActivate: [authGuard] },
  {
    path: "ngo",
    component: PageComponent,
    canActivate: [roleGuard("NGO_ADMIN")],
  },
  {
    path: "matched",
    canMatch: [roleGuard(["DONOR_ADMIN"])],
    component: PageComponent,
  },
  { path: "matched-auth", canMatch: [authGuard], component: PageComponent },
  {
    path: "org",
    component: PageComponent,
    canActivate: [activeOrganizationGuard],
  },
  {
    path: "verified",
    component: PageComponent,
    canActivate: [organizationStatusGuard],
  },
  {
    path: "pending-only",
    component: PageComponent,
    canActivate: [organizationStatusGuard],
    data: { requiredOrganizationStatus: "PENDING" },
  },
  {
    path: "bogus-status",
    component: PageComponent,
    canActivate: [organizationStatusGuard],
    data: { requiredOrganizationStatus: "nope" },
  },
  { path: "**", component: PageComponent },
];

function setup(adapter: FakeAuthAdapter = createFakeAuthAdapter()) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(ROUTES),
      { provide: AUTH_ADAPTER, useValue: adapter },
    ],
  });
  return {
    adapter,
    router: TestBed.inject(Router),
    store: TestBed.inject(ReturnRouteStore),
  };
}
const matchedPath = (router: Router): string | undefined | null =>
  router.routerState.snapshot.root.firstChild?.routeConfig?.path;

beforeAll(() => {
  getTestBed().initTestEnvironment(
    BrowserTestingModule,
    platformBrowserTesting(),
  );
});
afterEach(() => TestBed.resetTestingModule());

describe("isSafeReturnRoute", () => {
  test.each(["/", "/home", "/donations/42?tab=a#top", "/a%20b", "/a/b/"])(
    "accepts %s",
    (p) => {
      expect(isSafeReturnRoute(p)).toBe(true);
    },
  );

  test.each([
    "",
    "home",
    "//evil.example",
    "/\\evil.example",
    "\\evil.example",
    "/a\\b",
    "https://evil.example",
    "javascript:alert(1)",
    "http:/evil.example",
    "/%2Fevil.example",
    "/%5Cevil.example",
    "/%252F%252Fevil",
    "/%25252F%25252Fevil",
    "/a%0Ab",
    "/a\tb",
    "/%E0%A4%A",
    "/\u0000",
  ])("rejects %j", (p) => {
    expect(isSafeReturnRoute(p)).toBe(false);
  });

  test("rejects non-strings", () => {
    for (const v of [null, undefined, 1, {}, ["/a"]])
      expect(isSafeReturnRoute(v)).toBe(false);
  });

  test("property: anything accepted resolves to the same origin and never starts with // or /\\", () => {
    fc.assert(
      fc.property(fc.string(), (suffix) => {
        for (const candidate of [
          suffix,
          `/${suffix}`,
          `//${suffix}`,
          `/\\${suffix}`,
        ]) {
          if (!isSafeReturnRoute(candidate)) continue;
          expect(candidate.startsWith("/")).toBe(true);
          expect(candidate.startsWith("//")).toBe(false);
          expect(candidate.includes("\\")).toBe(false);
          expect(new URL(candidate, "http://probe.invalid").origin).toBe(
            "http://probe.invalid",
          );
        }
      }),
    );
  });
});

describe("ReturnRouteStore", () => {
  test("keeps a safe route in memory, consume returns and clears it", () => {
    const store = new ReturnRouteStore();
    expect(store.set("/donations")).toBe(true);
    expect(store.route()).toBe("/donations");
    expect(store.consume()).toBe("/donations");
    expect(store.route()).toBeNull();
  });

  test("refuses an unsafe route and keeps the previous value", () => {
    const store = new ReturnRouteStore();
    store.set("/ok");
    expect(store.set("//evil.example")).toBe(false);
    expect(store.route()).toBe("/ok");
  });
});

describe("authGuard", () => {
  test("waits while initializing, then lets a signed-in user through", async () => {
    const { adapter, router } = setup(
      createFakeAuthAdapter({ restorable: context() }),
    );
    const navigation = router.navigateByUrl("/private");
    await Promise.resolve();
    expect(router.url).toBe("/");
    await adapter.restoreSession();
    await navigation;
    expect(router.url).toBe("/private");
  });

  test("redirects a signed-out user to login and keeps the requested path in memory only", async () => {
    const { adapter, router, store } = setup();
    await adapter.restoreSession();
    await router.navigateByUrl("/private?tab=1");
    expect(router.url).toBe("/login");
    expect(store.route()).toBe("/private?tab=1");
    expect(window.location.href).not.toContain("private");
    expect(JSON.stringify(window.history.state ?? null)).not.toContain(
      "private",
    );
  });

  test("treats reauthRequired as signed out", async () => {
    const { adapter, router, store } = setup(
      createFakeAuthAdapter({ restorable: context() }),
    );
    await adapter.restoreSession();
    adapter.expireSession();
    await router.navigateByUrl("/private");
    expect(router.url).toBe("/login");
    expect(store.route()).toBe("/private");
  });

  test("works as canMatch and records the requested path", async () => {
    const { adapter, router, store } = setup();
    await adapter.restoreSession();
    await router.navigateByUrl("/matched-auth");
    expect(router.url).toBe("/login");
    expect(store.route()).toBe("/matched-auth");
  });

  test("does not store the login route itself as the return route", async () => {
    const { adapter, router, store } = setup();
    await adapter.restoreSession();
    await router.navigateByUrl("/private");
    store.clear();
    await router.navigateByUrl("/matched-auth");
    store.clear();
    await router.navigateByUrl("/login");
    expect(store.route()).toBeNull();
  });
});

describe("guestGuard", () => {
  test("allows a signed-out user", async () => {
    const { adapter, router } = setup();
    await adapter.restoreSession();
    await router.navigateByUrl("/login");
    expect(router.url).toBe("/login");
  });

  test("sends a signed-in user to the pending return route, else home", async () => {
    const { adapter, router, store } = setup(
      createFakeAuthAdapter({ restorable: context() }),
    );
    await adapter.restoreSession();
    store.set("/private");
    await router.navigateByUrl("/login");
    expect(router.url).toBe("/private");
    expect(store.route()).toBeNull();
    await router.navigateByUrl("/login");
    expect(router.url).toBe("/");
  });
});

describe("roleGuard", () => {
  test("canActivate: allows a held role, redirects a missing role to forbidden", async () => {
    const { adapter, router } = setup(
      createFakeAuthAdapter({
        restorable: context({
          memberships: [membership({ role: "NGO_STAFF" })],
        }),
      }),
    );
    await adapter.restoreSession();
    await router.navigateByUrl("/ngo");
    expect(router.url).toBe("/forbidden");
  });

  test("canActivate: allows NGO_ADMIN", async () => {
    const { adapter, router } = setup(
      createFakeAuthAdapter({ restorable: context() }),
    );
    await adapter.restoreSession();
    await router.navigateByUrl("/ngo");
    expect(router.url).toBe("/ngo");
  });

  test("canMatch: a denied role leaves the route unmatched (not-found), without a redirect", async () => {
    const { adapter, router } = setup(
      createFakeAuthAdapter({ restorable: context() }),
    );
    await adapter.restoreSession();
    await router.navigateByUrl("/matched");
    expect(router.url).toBe("/matched");
    expect(matchedPath(router)).toBe("**");
  });

  test("redirects a signed-out user to login", async () => {
    const { adapter, router, store } = setup();
    await adapter.restoreSession();
    await router.navigateByUrl("/ngo");
    expect(router.url).toBe("/login");
    expect(store.route()).toBe("/ngo");
  });

  test("a role held only in a non-active organization is denied", async () => {
    const { adapter, router } = setup(
      createFakeAuthAdapter({
        restorable: context({
          memberships: [
            membership({ organizationId: "org-1", role: "NGO_STAFF" }),
            membership({ organizationId: "org-2", role: "NGO_ADMIN" }),
          ],
        }),
      }),
    );
    await adapter.restoreSession();
    await router.navigateByUrl("/ngo");
    expect(router.url).toBe("/forbidden");
  });
});

describe("organization guards", () => {
  test("activeOrganizationGuard requires an active organization present in memberships", async () => {
    const { adapter, router } = setup(
      createFakeAuthAdapter({
        restorable: { userId: "u-1", memberships: [membership()] },
      }),
    );
    await adapter.restoreSession();
    await router.navigateByUrl("/org");
    expect(router.url).toBe("/forbidden");
  });

  test("activeOrganizationGuard allows any status when an organization is active", async () => {
    const { adapter, router } = setup(
      createFakeAuthAdapter({
        restorable: context({
          memberships: [membership({ organizationStatus: "SUSPENDED" })],
        }),
      }),
    );
    await adapter.restoreSession();
    await router.navigateByUrl("/org");
    expect(router.url).toBe("/org");
  });

  test("organizationStatusGuard defaults to VERIFIED and denies a suspended organization", async () => {
    const { adapter, router } = setup(
      createFakeAuthAdapter({
        restorable: context({
          memberships: [membership({ organizationStatus: "SUSPENDED" })],
        }),
      }),
    );
    await adapter.restoreSession();
    await router.navigateByUrl("/verified");
    expect(router.url).toBe("/forbidden");
  });

  test("organizationStatusGuard allows a verified organization", async () => {
    const { adapter, router } = setup(
      createFakeAuthAdapter({ restorable: context() }),
    );
    await adapter.restoreSession();
    await router.navigateByUrl("/verified");
    expect(router.url).toBe("/verified");
  });

  test("organizationStatusGuard reads the required status from route data and denies unknown values", async () => {
    const { adapter, router } = setup(
      createFakeAuthAdapter({
        restorable: context({
          memberships: [membership({ organizationStatus: "PENDING" })],
        }),
      }),
    );
    await adapter.restoreSession();
    await router.navigateByUrl("/pending-only");
    expect(router.url).toBe("/pending-only");
    await router.navigateByUrl("/bogus-status");
    expect(router.url).toBe("/forbidden");
  });

  test("a signed-out user is sent to login", async () => {
    const { adapter, router } = setup();
    await adapter.restoreSession();
    await router.navigateByUrl("/verified");
    expect(router.url).toBe("/login");
  });
});
