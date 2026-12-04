import { expect, test } from "vitest";
import { routes } from "./index.ts";

test("the public entry point exports one scoped root route", () => {
  expect(Array.isArray(routes)).toBe(true);
  expect(routes).toHaveLength(1);
  expect(routes[0]?.path).toBe("");
  expect(routes[0]?.providers?.length).toBeGreaterThan(0);
});

test("the default child route renders the impact dashboard page", () => {
  const children = routes[0]?.children ?? [];
  expect(children.map((child) => child.path)).toEqual([""]);
  expect(children[0]?.pathMatch).toBe("full");
  expect(children[0]?.component?.name).toBe("ImpactDashboardPage");
});
