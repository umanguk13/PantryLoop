import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Tests run with cwd = apps/frontend/mobile.
const androidManifestPath = resolve(
  process.cwd(),
  "android/app/src/main/AndroidManifest.xml",
);
const infoPlistPath = resolve(process.cwd(), "ios/App/App/Info.plist");

// Permissions the delivered adapters require (task 40.4): network status, camera, geolocation,
// and push notifications (POST_NOTIFICATIONS, needed to request notification permission on
// Android 13 and later).
const ALLOWED_ANDROID_PERMISSIONS = [
  "android.permission.INTERNET",
  "android.permission.ACCESS_NETWORK_STATE",
  "android.permission.CAMERA",
  "android.permission.ACCESS_COARSE_LOCATION",
  "android.permission.ACCESS_FINE_LOCATION",
  "android.permission.POST_NOTIFICATIONS",
];
const ALLOWED_IOS_USAGE_KEYS = [
  "NSCameraUsageDescription",
  "NSLocationWhenInUseUsageDescription",
];

describe("committed Android project (Requirements 25.2, 25.4)", () => {
  const manifest = readFileSync(androidManifestPath, "utf8");

  it("exists with a manifest and secrets-free layout", () => {
    expect(existsSync(androidManifestPath)).toBe(true);
    expect(existsSync(resolve(process.cwd(), "android/gradlew"))).toBe(true);
    expect(
      existsSync(resolve(process.cwd(), "android/app/release.keystore")),
    ).toBe(false);
    expect(
      existsSync(resolve(process.cwd(), "android/app/google-services.json")),
    ).toBe(false);
  });

  it("sets allowBackup false and usesCleartextTraffic false", () => {
    expect(manifest).toMatch(/android:allowBackup="false"/);
    expect(manifest).toMatch(/android:usesCleartextTraffic="false"/);
    expect(manifest).not.toMatch(/allowBackup="true"/);
    expect(manifest).not.toMatch(/usesCleartextTraffic="true"/);
  });

  it("declares only the permissions the adapters require", () => {
    const declared = [
      ...manifest.matchAll(/<uses-permission\s+android:name="([^"]+)"/g),
    ].map((m) => m[1]);
    expect(declared.length).toBeGreaterThan(0);
    for (const permission of declared) {
      expect(ALLOWED_ANDROID_PERMISSIONS).toContain(permission);
    }
    expect(new Set(declared).size).toBe(declared.length);
  });
});

describe("committed iOS project (Requirements 25.2, 25.5)", () => {
  const plist = readFileSync(infoPlistPath, "utf8");

  it("exists", () => {
    expect(existsSync(infoPlistPath)).toBe(true);
  });

  it("keeps App Transport Security enabled", () => {
    expect(plist).not.toMatch(
      /<key>NSAllowsArbitraryLoads\w*<\/key>\s*<true\s*\/>/,
    );
    expect(plist).not.toMatch(
      /<key>NSExceptionAllowsInsecureHTTPLoads<\/key>\s*<true/,
    );
    expect(plist).toMatch(
      /<key>NSAppTransportSecurity<\/key>\s*<dict>\s*<key>NSAllowsArbitraryLoads<\/key>\s*<false\s*\/>/,
    );
  });

  it("declares only the usage descriptions the adapters require", () => {
    const keys = [
      ...plist.matchAll(/<key>(NS\w+UsageDescription)<\/key>/g),
    ].map((m) => m[1]);
    expect([...keys].sort()).toEqual([...ALLOWED_IOS_USAGE_KEYS].sort());
  });
});
