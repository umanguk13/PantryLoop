/**
 * Shared Platform_Port contract-test suite (Requirement 32.5).
 *
 * One suite, parameterized over an implementation factory. The web adapters run it today.
 * The Capacitor fakes (task 40.6) and Electron fakes (task 37.5) call the same function.
 *
 * The suite asserts only behavior every implementation must share. Platform-specific outcomes
 * (for example whether secure storage persists) are asserted conditionally on the capability the
 * implementation declares. This file imports `vitest`, so it is deliberately not exported from
 * the library's production `index.ts`.
 */
import { describe, expect, test } from "vitest";
import {
  LIFECYCLE_EVENTS,
  OPERATING_SYSTEMS,
  PLATFORM_KINDS,
  PREFERENCE_KEYS,
  PUSH_PERMISSION_STATES,
  SECURITY_LEVELS,
  UNAVAILABLE_REASONS,
  type CameraPort,
  type ExternalLinkPort,
  type GeolocationPort,
  type LifecyclePort,
  type NetworkStatusPort,
  type PermissionsPort,
  type PlatformDetectionPort,
  type PreferencesPort,
  type PushReadinessPort,
  type SecureStoragePort,
  type WindowInfoPort,
} from "../ports.ts";

/** The set of ports an implementation must provide. */
export interface PlatformPortImplementation {
  readonly platformDetection: PlatformDetectionPort;
  readonly secureStorage: SecureStoragePort;
  readonly preferences: PreferencesPort;
  readonly camera: CameraPort;
  readonly geolocation: GeolocationPort;
  readonly networkStatus: NetworkStatusPort;
  readonly permissions: PermissionsPort;
  readonly externalLinks: ExternalLinkPort;
  readonly pushReadiness: PushReadinessPort;
  readonly lifecycle: LifecyclePort;
  readonly windowInfo: WindowInfoPort;
}

/** Creates a fresh implementation for each test. */
export type PlatformPortFactory = () => PlatformPortImplementation;

function expectPortResult(result: unknown): void {
  expect(result).toBeTypeOf("object");
  const r = result as { status: string; reason?: string };
  expect(["ok", "unavailable"]).toContain(r.status);
  if (r.status === "unavailable") {
    expect(UNAVAILABLE_REASONS as readonly string[]).toContain(r.reason);
  }
}

function expectUnavailable(result: unknown, reason: string): void {
  expect(result).toEqual({ status: "unavailable", reason });
}

/**
 * Registers the contract suite. Call it at the top level of a `*.test.ts` file.
 *
 * @param implementationName label for the `describe` block, such as `web` or `capacitor fakes`
 * @param create factory returning a fresh implementation of every port
 */
export function runPlatformPortContract(
  implementationName: string,
  create: PlatformPortFactory,
): void {
  describe(`Platform_Port contract: ${implementationName}`, () => {
    test("provides every port", () => {
      const impl = create();
      for (const port of [
        "platformDetection",
        "secureStorage",
        "preferences",
        "camera",
        "geolocation",
        "networkStatus",
        "permissions",
        "externalLinks",
        "pushReadiness",
        "lifecycle",
        "windowInfo",
      ] as const) {
        expect(impl[port], port).toBeDefined();
      }
    });

    test("platform detection is synchronous and returns members of the closed lists", () => {
      const info = create().platformDetection.detect();
      expect(PLATFORM_KINDS as readonly string[]).toContain(info.kind);
      expect(OPERATING_SYSTEMS as readonly string[]).toContain(
        info.operatingSystem,
      );
    });

    test("secure storage declares a level and honors it", async () => {
      const { secureStorage } = create();
      expect(SECURITY_LEVELS as readonly string[]).toContain(
        secureStorage.securityLevel,
      );
      const key = "contract-key";
      const set = await secureStorage.set(key, "contract-value");
      expectPortResult(set);
      const got = await secureStorage.get(key);
      expectPortResult(got);
      if (secureStorage.securityLevel === "none") {
        // No protection means nothing is persisted and nothing is read back.
        expect(set.status).toBe("unavailable");
        expect(got.status).toBe("unavailable");
      } else {
        expect(set).toEqual({ status: "ok", value: true });
        expect(got).toEqual({ status: "ok", value: "contract-value" });
        expect(await secureStorage.remove(key)).toEqual({
          status: "ok",
          value: true,
        });
        expect(await secureStorage.get(key)).toEqual({
          status: "ok",
          value: null,
        });
      }
    });

    test("preferences round-trip allowlisted keys", async () => {
      const { preferences } = create();
      const key = PREFERENCE_KEYS[0];
      expect(await preferences.set(key, "contract")).toEqual({
        status: "ok",
        value: true,
      });
      expect(await preferences.get(key)).toEqual({
        status: "ok",
        value: "contract",
      });
      expect(await preferences.remove(key)).toEqual({
        status: "ok",
        value: true,
      });
      expect(await preferences.get(key)).toEqual({ status: "ok", value: null });
    });

    test("preferences refuse keys outside the allowlist", async () => {
      const { preferences } = create();
      for (const key of ["accessToken", "token", "password", ""]) {
        expectUnavailable(await preferences.get(key), "disallowed");
        expectUnavailable(await preferences.set(key, "x"), "disallowed");
        expectUnavailable(await preferences.remove(key), "disallowed");
      }
    });

    test("preferences refuse credential-like and contact-like values", async () => {
      const { preferences } = create();
      const key = PREFERENCE_KEYS[0];
      for (const value of [
        "someone@example.org",
        "Bearer abc.def.ghi",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln",
      ]) {
        expectUnavailable(await preferences.set(key, value), "disallowed");
      }
      expect(await preferences.get(key)).toEqual({ status: "ok", value: null });
    });

    test("external links refuse every URL that is not https", async () => {
      const { externalLinks } = create();
      for (const url of [
        "http://example.org",
        "javascript:alert(1)",
        "data:text/html,x",
        "file:///etc/passwd",
        "not a url",
        "",
      ]) {
        expectUnavailable(await externalLinks.open(url), "disallowed");
      }
    });

    test("network status reports a boolean and unsubscribes idempotently", () => {
      const { networkStatus } = create();
      expect(typeof networkStatus.online).toBe("boolean");
      const off = networkStatus.onChange(() => undefined);
      expect(off).toBeTypeOf("function");
      expect(() => {
        off();
        off();
      }).not.toThrow();
    });

    test("camera and geolocation report availability as a boolean", async () => {
      const { camera, geolocation } = create();
      expect(typeof (await camera.isAvailable())).toBe("boolean");
      expect(typeof (await geolocation.isAvailable())).toBe("boolean");
    });

    test("geolocation does not throw when unavailable and returns a typed result", async () => {
      const { geolocation } = create();
      if (await geolocation.isAvailable()) return; // would prompt a real device
      expectUnavailable(
        await geolocation.getCurrentPosition(),
        "unsupported-platform",
      );
    });

    test("permissions return typed results and never throw", async () => {
      const { permissions } = create();
      for (const name of ["camera", "geolocation", "notifications"] as const) {
        expectPortResult(await permissions.check(name));
      }
      expectPortResult(await permissions.openSettings());
    });

    test("push readiness reports a closed state, refuses when unsupported, unsubscribes safely", async () => {
      const { pushReadiness } = create();
      const state = await pushReadiness.getPermissionState();
      expect(PUSH_PERMISSION_STATES as readonly string[]).toContain(state);
      if (state === "unsupported") {
        expectPortResult(await pushReadiness.register());
        expect((await pushReadiness.register()).status).toBe("unavailable");
        expect((await pushReadiness.requestPermission()).status).toBe(
          "unavailable",
        );
      }
      const off = pushReadiness.onNotificationReceived(() => undefined);
      expect(() => {
        off();
        off();
      }).not.toThrow();
    });

    test("lifecycle listeners return idempotent unsubscribe functions", () => {
      const { lifecycle } = create();
      const seen: string[] = [];
      const offEvent = lifecycle.onEvent((e) => seen.push(e));
      const offBack = lifecycle.onBackRequest(() => undefined);
      expect(() => {
        offEvent();
        offEvent();
        offBack();
        offBack();
      }).not.toThrow();
      for (const e of seen)
        expect(LIFECYCLE_EVENTS as readonly string[]).toContain(e);
    });

    test("window info returns non-negative metrics and an idempotent unsubscribe", () => {
      const { windowInfo } = create();
      const info = windowInfo.getInfo();
      for (const n of [
        info.width,
        info.height,
        info.chromeInsetTop,
        info.safeArea.top,
        info.safeArea.right,
        info.safeArea.bottom,
        info.safeArea.left,
      ]) {
        expect(Number.isFinite(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
      }
      const off = windowInfo.onChange(() => undefined);
      expect(() => {
        off();
        off();
      }).not.toThrow();
    });
  });
}
