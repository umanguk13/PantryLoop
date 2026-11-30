import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  mapIssuesToFieldErrors,
  parseRuntimeConfig,
  validateWithSchema,
} from "./index.ts";

const validConfig = {
  apiBaseUrl: "/api/v1",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en", "gu"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: { demo: true },
};

describe("parseRuntimeConfig", () => {
  test("accepts a valid config", () => {
    const r = parseRuntimeConfig(validConfig);
    expect(r.ok).toBe(true);
  });

  test("rejects unknown environment, locale outside enabledLocales and extra keys", () => {
    expect(
      parseRuntimeConfig({ ...validConfig, environmentName: "qa" }).ok,
    ).toBe(false);
    expect(parseRuntimeConfig({ ...validConfig, defaultLocale: "hi" }).ok).toBe(
      false,
    );
    expect(parseRuntimeConfig({ ...validConfig, secret: "x" }).ok).toBe(false);
    expect(parseRuntimeConfig(null).ok).toBe(false);
  });

  test("issues carry a path and do not echo the rejected value", () => {
    const r = parseRuntimeConfig({ ...validConfig, apiBaseUrl: 42 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues[0]?.path).toBe("apiBaseUrl");
      expect(JSON.stringify(r.issues)).not.toContain("42");
    }
  });
});

describe("form bridge", () => {
  const schema = z.object({
    name: z.string().min(1, "validation.required"),
    qty: z.number().positive("validation.positive"),
  });

  test("returns the value on success", () => {
    expect(validateWithSchema(schema, { name: "Rice", qty: 2 })).toEqual({
      ok: true,
      value: { name: "Rice", qty: 2 },
    });
  });

  test("maps failures to path -> message key", () => {
    const r = validateWithSchema(schema, { name: "", qty: -1 });
    expect(r).toEqual({
      ok: false,
      errors: { name: "validation.required", qty: "validation.positive" },
    });
  });

  test("maps server issues, first message per path wins", () => {
    expect(
      mapIssuesToFieldErrors([
        { path: "name", message: "a" },
        { path: "name", message: "b" },
        { path: "", message: "form" },
      ]),
    ).toEqual({ name: "a", "": "form" });
    expect(mapIssuesToFieldErrors(undefined)).toEqual({});
  });

  test("a server path named __proto__ does not pollute", () => {
    const e = mapIssuesToFieldErrors([{ path: "__proto__", message: "x" }]);
    expect(Object.getPrototypeOf(e)).toBeNull();
    expect(({} as Record<string, unknown>)["x"]).toBeUndefined();
  });
});
