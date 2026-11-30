import { expect, test } from "vitest";
import * as entry from "./index.ts";

test("public entry point loads", () => {
  expect(typeof entry).toBe("object");
});

test("every Platform_Port has a distinct injection token", () => {
  const tokens = [
    entry.PLATFORM_DETECTION,
    entry.SECURE_STORAGE,
    entry.PREFERENCES,
    entry.CAMERA,
    entry.GEOLOCATION,
    entry.NETWORK_STATUS,
    entry.PERMISSIONS,
    entry.EXTERNAL_LINKS,
    entry.PUSH_READINESS,
    entry.LIFECYCLE,
    entry.WINDOW_INFO,
  ];
  expect(new Set(tokens).size).toBe(11);
  for (const token of tokens) {
    expect(String(token)).toMatch(/^InjectionToken [A-Z_]+$/);
  }
});

test("result helpers build typed ok and unavailable outcomes", () => {
  expect(entry.portOk(1)).toEqual({ status: "ok", value: 1 });
  expect(entry.portUnavailable("unsupported-platform")).toEqual({
    status: "unavailable",
    reason: "unsupported-platform",
  });
});

test("preference key allowlist is closed", () => {
  expect(entry.isPreferenceKey("theme")).toBe(true);
  expect(entry.isPreferenceKey("accessToken")).toBe(false);
});

test("secure storage security levels match Requirement 24.6", () => {
  expect([...entry.SECURITY_LEVELS]).toEqual([
    "os-keystore",
    "memory-only",
    "none",
  ]);
});
