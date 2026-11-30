import "./test-setup.ts";
import { expect, test } from "vitest";
import * as entry from "./index.ts";

test("public entry point exposes tokens and wrapper components", () => {
  expect(entry.TOKEN_PREFIX).toBe("--pl-");
  expect(typeof entry.ButtonComponent).toBe("function");
  expect(typeof entry.CardComponent).toBe("function");
});
