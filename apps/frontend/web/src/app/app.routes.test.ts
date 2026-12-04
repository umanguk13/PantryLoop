// Validates: Requirements 6.1, 6.4, 6.7, 6.8, 35.2, 17.1, 17.2
import { Location } from "@angular/common";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router, type Routes } from "@angular/router";
import {
  AUTH_ADAPTER,
  AUTH_ROUTES,
  ReturnRouteStore,
} from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import type { FeatureRouteConfig } from "@pantryloop/frontend/core/layout";
import type {
  Membership,
  PlatformRole,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { initAngularTestEnvironment } from "../test-setup.ts";
import { authRoutesFor } from "./auth/provide-app-auth.ts";
import { FORBIDDEN_PATH, LOGIN_PATH, createAppRoutes } from "./app.routes.ts";

beforeAll(() => {
  initAngularTestEnvironment();
});
afterEach(() => {
  TestBed.resetTestingModule();
});

@Component({ selector: "pl-test-feature-page", template: "" })
class FeaturePageComponent {}

const featureConfig = (role: PlatformRole): FeatureRouteConfig => ({
  path: "restricted-area",
  titleKey: "restricted.title",
  navLabelKey: "restricted.nav",
  iconToken: "box",
  order: 1,
  roles: [role],
  loadChildren: () =>
    [{ path: "", component: FeaturePageComponent }] satisfies Routes,
});

const membership = (role: PlatformRole): Membership => ({
  organizationId: "org-1",
  organizationType: "NGO",
  role,
  organizationStatus: "VERIFIED",
});
const contextFor = (role: PlatformRole): RequestContext => ({
  userId: "u-1",
  memberships: [membership(role)],
  activeOrganizationId: "org-1",
});

/** Router and fake adapter only. No outlet is rendered, so no component is created. */
async function setup(
  routes: Routes,
  signedInAs?: PlatformRole,
): Promise<Router> {
  const adapter = createFakeAuthAdapter(
    signedInAs === undefined ? {} : { restorable: contextFor(signedInAs) },
  );
  TestBed.configureTestingModule({
    providers: [
      provideRouter(routes),
      { provide: AUTH_ADAPTER, useValue: adapter },
    ],
  });
  await adapter.restoreSession();
  return TestBed.inject(Router);
}

/** Route paths from the root down to the deepest activated route. */
function activePaths(router: Router): string[] {
  const paths: string[] = [];
  for (
    let route = router.routerState.snapshot.root.firstChild;
    route !== null;
    route = route.firstChild
  ) {
    paths.push(route.routeConfig?.path ?? "(none)");
  }
  return paths;
}

describe("route table shape", () => {
  test("one top-level layout route renders the Shell, with the not-found route last", () => {
    const routes = createAppRoutes();
    expect(routes).toHaveLength(1);
    const layout = routes[0];
    expect(layout?.path).toBe("");
    expect(layout?.component?.name).toBe("ShellLayoutComponent");
    const children = layout?.children ?? [];
    expect(children.map((r) => r.path)).toEqual(["login", "gallery", "", "**"]);
  });

  test("login is guest-only and the app branch is guarded, with no guard on not-found", () => {
    const children = createAppRoutes()[0]?.children ?? [];
    const byPath = (path: string) => children.find((r) => r.path === path);
    expect(byPath("login")?.canActivate).toHaveLength(1);
    expect(byPath("")?.canActivate).toHaveLength(1);
    expect(byPath("")?.canActivateChild).toHaveLength(1);
    expect(byPath("**")?.canActivate).toBeUndefined();
    expect(byPath("**")?.canMatch).toBeUndefined();
  });

  test("the app branch holds home and forbidden, and every page route carries a title key", () => {
    const children = createAppRoutes()[0]?.children ?? [];
    const branch = children.find((r) => r.path === "")?.children ?? [];
    expect(branch.map((r) => r.path)).toEqual([
      FORBIDDEN_PATH,
      "",
      "organizations",
      "donations",
      "ai-assistance",
      "marketplace",
      "reservations",
      "fulfillment",
      "delivery-operations",
      "notifications",
      "impact",
    ]);
    for (const route of [...children, ...branch]) {
      if (route.path === "" && route.children !== undefined) continue;
      if (route.path === "gallery") continue;
      expect(
        (route.data as { titleKey?: unknown } | undefined)?.titleKey,
      ).toEqual(expect.any(String));
    }
  });

  test("feature routes are lazy, guarded with canMatch, and placed in the app branch", () => {
    const children =
      createAppRoutes({
        features: [featureConfig("DONOR_ADMIN")],
        development: [],
      })[0]?.children ?? [];
    const branch = children.find((r) => r.path === "")?.children ?? [];
    const feature = branch.find((r) => r.path === "restricted-area");
    expect(feature?.loadChildren).toBeTypeOf("function");
    expect(feature?.canMatch).toHaveLength(2);
    expect(branch.at(-1)?.path).toBe("restricted-area");
  });

  test("the redirect targets given to the guards match the route paths", () => {
    const routes = authRoutesFor({
      login: LOGIN_PATH,
      forbidden: FORBIDDEN_PATH,
    });
    expect(routes).toEqual({
      login: "/login",
      home: "/",
      forbidden: "/forbidden",
    });
    const defaults = TestBed.inject(AUTH_ROUTES);
    expect(routes).toEqual(defaults);
  });
});

describe("navigation with a fake adapter", () => {
  test("a signed-out user is sent to login with the requested path kept in memory only", async () => {
    const router = await setup(createAppRoutes({ development: [] }));
    await router.navigateByUrl("/");
    expect(router.url).toBe("/login");
    expect(TestBed.inject(ReturnRouteStore).route()).toBe("/");
    expect(activePaths(router)).toEqual(["", "login"]);
  });

  test("redirects carry no query, fragment or history state", async () => {
    const router = await setup(createAppRoutes({ development: [] }));
    await router.navigateByUrl("/forbidden");
    expect(router.url).toBe("/login");
    expect(router.url).not.toMatch(/[?#]/);
    const state = TestBed.inject(Location).getState() as Record<
      string,
      unknown
    > | null;
    expect(
      Object.keys(state ?? {}).filter((k) => k !== "navigationId"),
    ).toEqual([]);
  });

  test("a signed-in user opens home, and login sends them home", async () => {
    const router = await setup(
      createAppRoutes({ development: [] }),
      "NGO_ADMIN",
    );
    await router.navigateByUrl("/");
    expect(activePaths(router)).toEqual(["", "", ""]);
    await router.navigateByUrl("/login");
    expect(router.url).toBe("/");
  });

  test("the forbidden route needs a session", async () => {
    const out = await setup(createAppRoutes({ development: [] }));
    await out.navigateByUrl("/forbidden");
    expect(out.url).toBe("/login");
    TestBed.resetTestingModule();
    const inn = await setup(createAppRoutes({ development: [] }), "NGO_ADMIN");
    await inn.navigateByUrl("/forbidden");
    expect(inn.url).toBe("/forbidden");
    expect(activePaths(inn)).toEqual(["", "", "forbidden"]);
  });

  test("an unknown URL renders not-found for signed-out and signed-in users alike", async () => {
    const out = await setup(createAppRoutes({ development: [] }));
    await out.navigateByUrl("/no/such/page");
    expect(out.url).toBe("/no/such/page");
    expect(activePaths(out)).toEqual(["", "**"]);
    TestBed.resetTestingModule();
    const inn = await setup(createAppRoutes({ development: [] }), "NGO_ADMIN");
    await inn.navigateByUrl("/no/such/page");
    expect(activePaths(inn)).toEqual(["", "**"]);
  });

  test("a role-restricted feature matches for its role and falls through to not-found otherwise", async () => {
    const routes = createAppRoutes({
      features: [featureConfig("DONOR_ADMIN")],
      development: [],
    });
    const allowed = await setup(routes, "DONOR_ADMIN");
    await allowed.navigateByUrl("/restricted-area");
    expect(allowed.url).toBe("/restricted-area");
    expect(activePaths(allowed)).toEqual(["", "", "restricted-area", ""]);
    TestBed.resetTestingModule();
    const denied = await setup(routes, "NGO_ADMIN");
    await denied.navigateByUrl("/restricted-area");
    expect(activePaths(denied)).toEqual(["", "**"]);
  });

  test("the development gallery route is reachable without a session when included", async () => {
    const router = await setup(createAppRoutes());
    await router.navigateByUrl("/gallery");
    expect(router.url).toBe("/gallery");
    expect(activePaths(router)).toEqual(["", "gallery"]);
  });

  test("without development routes the gallery path is just an unknown URL", async () => {
    const router = await setup(createAppRoutes({ development: [] }));
    await router.navigateByUrl("/gallery");
    expect(activePaths(router)).toEqual(["", "**"]);
  });
});
