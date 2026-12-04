import { expect, test } from "vitest";
import * as entry from "./index.ts";

test("public entry point exports routes", () => {
  expect(Array.isArray(entry.routes)).toBe(true);
});

test("notification routes expose an inbox, activity feed and detail page", () => {
  const paths = entry.routes.flatMap(
    (route) => route.children?.map((child) => child.path) ?? [],
  );
  expect(paths).toContain("");
  expect(paths).toContain("activity");
  expect(paths).toContain(":id");
  expect(new Set(paths).size).toBe(paths.length);
});
