// PL-001 task 28.3, Requirements 4.3 and 4.5: the shipped example is a valid Runtime_Config.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseRuntimeConfig } from "@pantryloop/frontend/shared/validation";
import { describe, expect, test } from "vitest";

// The `test` target runs with the project directory (apps/frontend/web) as cwd.
const example = (): unknown =>
  JSON.parse(
    readFileSync(join(process.cwd(), "config.example.json"), "utf8"),
  ) as unknown;

describe("config.example.json", () => {
  test("validates with parseRuntimeConfig", () => {
    expect(parseRuntimeConfig(example()).ok).toBe(true);
  });

  test("points at the local Gateway and holds no credentials or tokens", () => {
    const config = example() as { apiBaseUrl: string };
    expect(config.apiBaseUrl).toBe("http://localhost:3000");
    const text = JSON.stringify(config).toLowerCase();
    for (const word of ["secret", "token", "key", "password", "bearer"]) {
      expect(text).not.toContain(word);
    }
  });
});
