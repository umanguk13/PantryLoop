import { describe, expect, test } from "vitest";
import { parseRuntimeConfig, runtimeConfigSchema } from "./runtime-config.ts";

// Requirement 4.2: invalid runtime configuration is rejected without echoing values.
const valid = {
  apiBaseUrl: "https://api.example.test",
  environmentName: "production",
  defaultLocale: "gu",
  enabledLocales: ["en", "gu", "hi"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: { demo: true, beta: false },
};

function issuePaths(input: unknown): string[] {
  const r = parseRuntimeConfig(input);
  if (r.ok) throw new Error("expected failure");
  return r.issues.map((i) => i.path);
}

describe("runtimeConfigSchema / parseRuntimeConfig", () => {
  test("accepts a valid payload and returns it unchanged", () => {
    const r = parseRuntimeConfig(valid);
    expect(r).toEqual({ ok: true, config: valid });
    expect(runtimeConfigSchema.safeParse(valid).success).toBe(true);
  });

  test("accepts a relative base URL and empty feature flags", () => {
    expect(
      parseRuntimeConfig({ ...valid, apiBaseUrl: "/api/v1", featureFlags: {} })
        .ok,
    ).toBe(true);
  });

  test.each([
    "apiBaseUrl",
    "environmentName",
    "defaultLocale",
    "enabledLocales",
    "defaultTimeZone",
    "featureFlags",
  ])("rejects a payload missing %s", (key) => {
    const { [key]: _omitted, ...rest } = valid as Record<string, unknown>;
    void _omitted;
    expect(issuePaths(rest)).toContain(key);
  });

  test.each([undefined, null, "config", 7, []])(
    "rejects non-object payload %j",
    (input) => {
      expect(parseRuntimeConfig(input).ok).toBe(false);
    },
  );

  test("rejects wrong field types", () => {
    expect(issuePaths({ ...valid, apiBaseUrl: 5 })).toContain("apiBaseUrl");
    expect(issuePaths({ ...valid, environmentName: true })).toContain(
      "environmentName",
    );
    expect(issuePaths({ ...valid, defaultTimeZone: {} })).toContain(
      "defaultTimeZone",
    );
    expect(issuePaths({ ...valid, enabledLocales: "en" })).toContain(
      "enabledLocales",
    );
    expect(issuePaths({ ...valid, featureFlags: [] })).toContain(
      "featureFlags",
    );
  });

  test("rejects unknown extra keys", () => {
    expect(parseRuntimeConfig({ ...valid, supabaseServiceKey: "x" }).ok).toBe(
      false,
    );
  });

  test("rejects unsupported locales and an empty enabledLocales list", () => {
    expect(issuePaths({ ...valid, defaultLocale: "fr" })).toContain(
      "defaultLocale",
    );
    expect(issuePaths({ ...valid, enabledLocales: ["en", "xx"] })).toContain(
      "enabledLocales.1",
    );
    expect(issuePaths({ ...valid, enabledLocales: [] })).toContain(
      "enabledLocales",
    );
  });

  test("rejects defaultLocale that is not in enabledLocales", () => {
    const r = parseRuntimeConfig({
      ...valid,
      defaultLocale: "hi",
      enabledLocales: ["en", "gu"],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues).toEqual([
        {
          path: "defaultLocale",
          message: "defaultLocale must be one of enabledLocales",
        },
      ]);
    }
  });

  test("rejects an empty base URL and empty time zone", () => {
    expect(issuePaths({ ...valid, apiBaseUrl: "" })).toContain("apiBaseUrl");
    expect(issuePaths({ ...valid, defaultTimeZone: "" })).toContain(
      "defaultTimeZone",
    );
  });

  test("rejects non-boolean feature flags and names the flag in the path", () => {
    expect(issuePaths({ ...valid, featureFlags: { demo: "yes" } })).toContain(
      "featureFlags.demo",
    );
    expect(issuePaths({ ...valid, featureFlags: { demo: 1 } })).toContain(
      "featureFlags.demo",
    );
    expect(issuePaths({ ...valid, featureFlags: { demo: null } })).toContain(
      "featureFlags.demo",
    );
  });

  test("rejects an unknown environment name", () => {
    expect(issuePaths({ ...valid, environmentName: "qa" })).toContain(
      "environmentName",
    );
  });

  test("issues never echo rejected values", () => {
    const secret = "SECRET-VALUE-9f3a";
    const inputs = [
      { ...valid, apiBaseUrl: 1234567 },
      { ...valid, environmentName: secret },
      { ...valid, defaultLocale: secret },
      { ...valid, enabledLocales: [secret] },
      { ...valid, defaultTimeZone: 987654 },
      { ...valid, featureFlags: { demo: secret } },
      { ...valid, extraKey: secret },
    ];
    for (const input of inputs) {
      const r = parseRuntimeConfig(input);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        const text = JSON.stringify(r.issues);
        expect(text).not.toContain(secret);
        expect(text).not.toContain("1234567");
        expect(text).not.toContain("987654");
      }
    }
  });
});
