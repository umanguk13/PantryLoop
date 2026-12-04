import "./test-setup.ts";
import { expect, test } from "vitest";
import * as entry from "./index.ts";

test("public entry point exposes the converter and field components", () => {
  expect(typeof entry.zodObjectToForm).toBe("function");
  expect(typeof entry.FormFieldComponent).toBe("function");
  expect(typeof entry.FieldControlDirective).toBe("function");
});
