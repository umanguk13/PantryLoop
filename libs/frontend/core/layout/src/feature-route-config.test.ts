// Validates: Requirements 6.1, 6.2, 6.3, 6.7
import "@angular/compiler";
import { Injector, runInInjectionContext } from "@angular/core";
import type { ActivatedRouteSnapshot, CanMatchFn } from "@angular/router";
import { describe, expect, test } from "vitest";
import {
  createTitleResolver,
  FEATURE_ROUTES,
  injectFeatureRoutes,
  provideFeatureRoutes,
  registerFeatureRoutes,
  sortFeatureRoutes,
  validateFeatureRouteConfigs,
  type FeatureRouteConfig,
} from "./index.ts";

const loadChildren = (): Promise<never[]> => Promise.resolve([]);

const make = (over: Partial<FeatureRouteConfig> = {}): FeatureRouteConfig => ({
  path: "donor",
  titleKey: "donor.title",
  navLabelKey: "donor.nav",
  iconToken: "donations",
  order: 10,
  loadChildren,
  ...over,
});

const allow: CanMatchFn = () => true;

function injectWith(configs: readonly FeatureRouteConfig[]) {
  const injector = Injector.create({
    providers: provideFeatureRoutes(...configs),
  });
  return runInInjectionContext(injector, () => injectFeatureRoutes());
}

describe("FeatureRouteConfig registry", () => {
  test("no registered features yields an empty list and empty routes", () => {
    const empty = runInInjectionContext(
      Injector.create({ providers: [] }),
      () => injectFeatureRoutes(),
    );
    expect(empty).toEqual([]);
    expect(registerFeatureRoutes([])).toEqual([]);
  });

  test("registered configs are returned sorted by order, ties by registration", () => {
    const a = make({ path: "a", order: 20 });
    const b = make({ path: "b", order: 10 });
    const c = make({ path: "c", order: 10 });
    expect(injectWith([a, b, c]).map((x) => x.path)).toEqual(["b", "c", "a"]);
    expect(sortFeatureRoutes([a, b]).map((x) => x.path)).toEqual(["b", "a"]);
  });

  test("a single registration is returned as a list", () => {
    expect(injectWith([make()])).toHaveLength(1);
    expect(FEATURE_ROUTES.toString()).toContain("FEATURE_ROUTES");
  });
});

describe("registerFeatureRoutes", () => {
  test("builds a lazy route with data fields and no guard for open features", () => {
    const [route] = registerFeatureRoutes([make()]);
    expect(route?.path).toBe("donor");
    expect(route?.loadChildren).toBe(loadChildren);
    expect(route?.canMatch).toBeUndefined();
    expect(route?.title).toBeUndefined();
    expect(route?.data).toEqual({
      titleKey: "donor.title",
      navLabelKey: "donor.nav",
      iconToken: "donations",
      order: 10,
      roles: [],
    });
  });

  test("restricted config gets the injected canMatch guards and status data", () => {
    const config = make({
      roles: ["DONOR_ADMIN"],
      requiredOrganizationStatus: "VERIFIED",
    });
    const seen: FeatureRouteConfig[] = [];
    const [route] = registerFeatureRoutes([config], {
      guards: {
        canMatchFor: (c) => {
          seen.push(c);
          return [allow];
        },
      },
    });
    expect(seen).toEqual([config]);
    expect(route?.canMatch).toEqual([allow]);
    expect(route?.data?.["requiredOrganizationStatus"]).toBe("VERIFIED");
    expect(route?.data?.["roles"]).toEqual(["DONOR_ADMIN"]);
  });

  test("restricted config without guards fails closed", () => {
    expect(() =>
      registerFeatureRoutes([make({ roles: ["NGO_ADMIN"] })]),
    ).toThrow(/needs canMatch guards/);
    expect(() =>
      registerFeatureRoutes([make({ requiresActiveOrganization: true })], {
        guards: { canMatchFor: () => [] },
      }),
    ).toThrow(/needs canMatch guards/);
  });

  test("title resolver translates the titleKey", () => {
    const [route] = registerFeatureRoutes([make()], {
      translate: (key) => `T(${key})`,
    });
    const resolver = createTitleResolver((k) => `T(${k})`);
    const snapshot = { data: route?.data } as unknown as ActivatedRouteSnapshot;
    expect(typeof route?.title).toBe("function");
    expect((resolver as (r: ActivatedRouteSnapshot) => string)(snapshot)).toBe(
      "T(donor.title)",
    );
  });
});

describe("validateFeatureRouteConfigs", () => {
  test.each([
    ["leading slash", make({ path: "/donor" })],
    ["query", make({ path: "donor?x=1" })],
    ["param", make({ path: ":id" })],
    ["wildcard", make({ path: "**" })],
    ["empty path", make({ path: "" })],
    ["bad icon token", make({ iconToken: "<svg/>" })],
    ["bad title key", make({ titleKey: "has space" })],
    ["non-finite order", make({ order: Number.NaN })],
    ["unknown role", make({ roles: ["ROOT" as never] })],
  ])("rejects %s", (_name, config) => {
    expect(() => validateFeatureRouteConfigs([config])).toThrow();
  });

  test("rejects duplicate paths and accepts nested lowercase paths", () => {
    expect(() =>
      validateFeatureRouteConfigs([make(), make({ titleKey: "x" })]),
    ).toThrow(/Duplicate/);
    expect(() =>
      validateFeatureRouteConfigs([make({ path: "ngo/reservations" })]),
    ).not.toThrow();
  });
});
