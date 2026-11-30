import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_ERROR_KINDS } from "@pantryloop/frontend/shared/models";
import { expect, test } from "vitest";

// Validates: Requirements 8.5, 8.7

const catalog = JSON.parse(
  readFileSync(
    join(process.cwd(), "src/assets/i18n/ui/en.json"),
    "utf8",
  ).replace(/^\uFEFF/, ""),
) as { state: Record<string, unknown>; errors: Record<string, unknown> };

const lookup = (key: string): unknown => {
  const [scope, ...path] = key.split(".");
  expect(scope).toBe("ui");
  return path.reduce<unknown>(
    (node, part) =>
      node !== null && typeof node === "object"
        ? (node as Record<string, unknown>)[part]
        : undefined,
    catalog,
  );
};

test("the ui catalog has a non-empty message for every ApiErrorKind", () => {
  for (const kind of API_ERROR_KINDS) {
    const text = lookup(`ui.errors.${kind}`);
    expect(typeof text, kind).toBe("string");
    expect((text as string).trim().length, kind).toBeGreaterThan(0);
  }
  expect(Object.keys(catalog.errors).sort()).toEqual(
    [...API_ERROR_KINDS].sort(),
  );
});

test("the ui catalog has the default state component keys", () => {
  for (const key of [
    "ui.state.loading.label",
    "ui.state.error.title",
    "ui.state.retry",
    "ui.state.offline.title",
    "ui.state.offline.description",
    "ui.state.forbidden.title",
    "ui.state.forbidden.description",
  ]) {
    expect(typeof lookup(key), key).toBe("string");
  }
});

test("error messages are generic: no placeholders, addresses or contact details", () => {
  for (const text of Object.values(catalog.errors) as string[]) {
    expect(text).not.toMatch(/[{}<>]|@|https?:|\d{5,}/);
  }
});
