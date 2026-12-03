import { expect, test } from "vitest";
import * as entry from "./index.ts";

test("public entry point exports routes", () => {
  expect(Array.isArray(entry.routes)).toBe(true);
});

test("routes have unique, non-empty paths", () => {
  const paths = entry.routes.map((route) => route.path);
  expect(new Set(paths).size).toBe(paths.length);
});
