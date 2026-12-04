import "@angular/compiler";
import { expect, test } from "vitest";
import * as entry from "./index.ts";

test("public entry point loads", () => {
  expect(typeof entry).toBe("object");
});
