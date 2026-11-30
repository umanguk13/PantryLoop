import "@angular/compiler";
import {
  ApplicationInitStatus,
  createEnvironmentInjector,
} from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import { expect, test, vi } from "vitest";
import fc from "fast-check";
import {
  detectPlatformKind,
  PLATFORM_DETECTION,
  PREFERENCES,
  providePlatformAdapters,
  SECURE_STORAGE,
  selectPlatformAdapters,
  type PlatformEnvironment,
  type PlatformLoaders,
} from "./index.ts";

const env = (over: Partial<PlatformEnvironment> = {}): PlatformEnvironment => ({
  capacitorIsNative: () => false,
  hasDesktopBridge: () => false,
  userAgent: () => "Mozilla/5.0 (Linux; Android 14)",
  ...over,
});

const nativeSecureStorage = {
  securityLevel: "os-keystore" as const,
  get: () => Promise.resolve({ status: "ok" as const, value: null }),
  set: () => Promise.resolve({ status: "ok" as const, value: true as const }),
  remove: () =>
    Promise.resolve({ status: "ok" as const, value: true as const }),
};

function loaders(overrides: Partial<PlatformLoaders> = {}): PlatformLoaders {
  return {
    capacitor: vi.fn(() => Promise.resolve(undefined)),
    electron: vi.fn(() => Promise.resolve(undefined)),
    ...overrides,
  };
}

test("detects web by default, capacitor and electron by marker", () => {
  expect(detectPlatformKind(env())).toBe("web");
  expect(detectPlatformKind(env({ capacitorIsNative: () => true }))).toBe(
    "capacitor",
  );
  expect(detectPlatformKind(env({ hasDesktopBridge: () => true }))).toBe(
    "electron",
  );
});

test("web selection never invokes a native loader", async () => {
  const l = loaders();
  const adapters = await selectPlatformAdapters({ env: env(), loaders: l });
  expect(l.capacitor).not.toHaveBeenCalled();
  expect(l.electron).not.toHaveBeenCalled();
  expect(adapters.platformDetection.detect()).toEqual({
    kind: "web",
    operatingSystem: "android",
  });
  expect(adapters.secureStorage.securityLevel).toBe("none");
});

test("loads only the capacitor implementation on capacitor and merges it over web", async () => {
  const l = loaders({
    capacitor: vi.fn(() =>
      Promise.resolve({ secureStorage: nativeSecureStorage }),
    ),
  });
  const adapters = await selectPlatformAdapters({
    env: env({ capacitorIsNative: () => true }),
    loaders: l,
  });
  expect(l.capacitor).toHaveBeenCalledOnce();
  expect(l.electron).not.toHaveBeenCalled();
  expect(adapters.platformDetection.detect().kind).toBe("capacitor");
  expect(adapters.secureStorage.securityLevel).toBe("os-keystore");
  expect(adapters.preferences).toBeDefined();
});

test("loads only the electron implementation on electron", async () => {
  const l = loaders({
    electron: vi.fn(() =>
      Promise.resolve({ secureStorage: nativeSecureStorage }),
    ),
  });
  const adapters = await selectPlatformAdapters({
    env: env({ hasDesktopBridge: () => true }),
    loaders: l,
  });
  expect(l.electron).toHaveBeenCalledOnce();
  expect(l.capacitor).not.toHaveBeenCalled();
  expect(adapters.platformDetection.detect().kind).toBe("electron");
});

test("falls back to web when the implementation is absent or fails to load", async () => {
  const absent = await selectPlatformAdapters({
    env: env({ capacitorIsNative: () => true }),
    loaders: loaders(),
  });
  expect(absent.platformDetection.detect().kind).toBe("web");
  expect(absent.secureStorage.securityLevel).toBe("none");

  const failing = await selectPlatformAdapters({
    env: env({ hasDesktopBridge: () => true }),
    loaders: loaders({
      electron: () => Promise.reject(new Error("chunk failed")),
    }),
  });
  expect(failing.platformDetection.detect().kind).toBe("web");
});

test("default loaders fall back to web when the native implementation is absent", async () => {
  const adapters = await selectPlatformAdapters({
    env: env({ hasDesktopBridge: () => true }),
  });
  expect(adapters.platformDetection.detect().kind).toBe("web");
});

test("property: detected kind is electron, else capacitor, else web", () => {
  fc.assert(
    fc.property(fc.boolean(), fc.boolean(), (bridge, native) => {
      const kind = detectPlatformKind(
        env({
          hasDesktopBridge: () => bridge,
          capacitorIsNative: () => native,
        }),
      );
      expect(kind).toBe(bridge ? "electron" : native ? "capacitor" : "web");
    }),
  );
});

test("providePlatformAdapters wires tokens after initialization", async () => {
  const app = await createApplication({
    providers: [
      providePlatformAdapters({
        env: env({ capacitorIsNative: () => true }),
        loaders: loaders({
          capacitor: () =>
            Promise.resolve({ secureStorage: nativeSecureStorage }),
        }),
      }),
    ],
  });
  try {
    await app.injector.get(ApplicationInitStatus).donePromise;
    expect(app.injector.get(PLATFORM_DETECTION).detect().kind).toBe(
      "capacitor",
    );
    expect(app.injector.get(SECURE_STORAGE).securityLevel).toBe("os-keystore");
    expect(app.injector.get(PREFERENCES)).toBeDefined();
  } finally {
    app.destroy();
  }
});

test("injecting a port before initialization completes fails loudly", async () => {
  const app = await createApplication();
  try {
    const child = createEnvironmentInjector(
      providePlatformAdapters({ loaders: loaders() }).filter(
        // Skip the initializer so the holder stays empty.
        (p) => !("ɵproviders" in (p as object)),
      ),
      app.injector,
    );
    expect(() => child.get(SECURE_STORAGE)).toThrow(/before initialization/);
  } finally {
    app.destroy();
  }
});
