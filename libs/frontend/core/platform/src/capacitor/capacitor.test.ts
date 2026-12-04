import { expect, test, vi } from "vitest";
import fc from "fast-check";
import {
  createFakeCapacitorBridge,
  type FakeBridge,
} from "../testing/capacitor-fake-bridge.ts";
import {
  CapacitorCamera,
  CapacitorExternalLinks,
  CapacitorGeolocation,
  CapacitorLifecycle,
  CapacitorNetworkStatus,
  CapacitorPreferences,
  CapacitorPushReadiness,
  CapacitorSecureStorage,
  mapNativeError,
  toPushPayload,
} from "./capacitor-adapters.ts";
import { loadCapacitorImplementation } from "./index.ts";

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

function fake(): FakeBridge {
  return createFakeCapacitorBridge();
}

test("preferences store under the prefix and refuse disallowed keys and values", async () => {
  const f = fake();
  const prefs = new CapacitorPreferences(f.bridge);
  expect(await prefs.set("theme", "dark")).toEqual({
    status: "ok",
    value: true,
  });
  expect(f.state.prefs.get("pl.pref.theme")).toBe("dark");
  expect(await prefs.get("theme")).toEqual({ status: "ok", value: "dark" });
  expect(await prefs.set("refreshToken", "x")).toEqual({
    status: "unavailable",
    reason: "disallowed",
  });
  expect(await prefs.set("theme", "a@b.org")).toEqual({
    status: "unavailable",
    reason: "disallowed",
  });
  expect(f.state.prefs.size).toBe(1);
  f.state.failWith = new Error("boom");
  expect(await prefs.get("theme")).toEqual({
    status: "unavailable",
    reason: "failed",
  });
});

test("external links open only https URLs through the browser plugin", async () => {
  const f = fake();
  const links = new CapacitorExternalLinks(f.bridge);
  expect(await links.open("https://example.org/a")).toEqual({
    status: "ok",
    value: true,
  });
  expect(f.state.opened).toEqual(["https://example.org/a"]);
  expect(await links.open("http://example.org")).toEqual({
    status: "unavailable",
    reason: "disallowed",
  });
  expect(f.state.opened).toHaveLength(1);
  f.state.failWith = new Error("x");
  expect(await links.open("https://example.org")).toEqual({
    status: "unavailable",
    reason: "failed",
  });
});

test("network status follows native readings and stops notifying after unsubscribe", async () => {
  const f = fake();
  f.state.connected = false;
  const net = new CapacitorNetworkStatus(f.bridge);
  await tick();
  expect(net.online).toBe(false);
  const seen: boolean[] = [];
  const off = net.onChange((o) => seen.push(o));
  f.network.emit({ connected: true });
  f.network.emit({ connected: true });
  expect(seen).toEqual([true]);
  off();
  f.network.emit({ connected: false });
  expect(seen).toEqual([true]);
  expect(net.online).toBe(false);
});

test("camera returns an image blob and maps cancel, denial and non-image results", async () => {
  const f = fake();
  const camera = new CapacitorCamera(f.bridge);
  const ok = await camera.takePhoto();
  expect(ok.status).toBe("ok");
  if (ok.status === "ok") expect(ok.value.contentType).toBe("image/jpeg");

  f.state.failWith = new Error("User cancelled photos app");
  expect(await camera.pickPhoto()).toEqual({
    status: "unavailable",
    reason: "cancelled",
  });
  f.state.failWith = new Error("User denied access to camera");
  expect(await camera.takePhoto()).toEqual({
    status: "unavailable",
    reason: "permission-denied",
  });
  f.state.failWith = undefined;
  f.state.media = undefined;
  expect(await camera.pickPhoto()).toEqual({
    status: "unavailable",
    reason: "cancelled",
  });
  f.state.media = { webPath: "https://app.pantryloop.invalid/x" };
  f.state.blob = new Blob(["x"], { type: "text/html" });
  expect(await camera.takePhoto()).toEqual({
    status: "unavailable",
    reason: "disallowed",
  });
  f.state.available.delete("Camera");
  expect(await camera.isAvailable()).toBe(false);
  expect(await camera.takePhoto()).toEqual({
    status: "unavailable",
    reason: "unsupported-platform",
  });
});

test("geolocation maps a position and native failures", async () => {
  const f = fake();
  const geo = new CapacitorGeolocation(f.bridge);
  expect(await geo.getCurrentPosition()).toEqual({
    status: "ok",
    value: {
      latitude: 23.0225,
      longitude: 72.5714,
      accuracy: 25,
      timestamp: 1_700_000_000_000,
    },
  });
  f.state.failWith = new Error("Location permission was denied");
  expect(await geo.getCurrentPosition()).toEqual({
    status: "unavailable",
    reason: "permission-denied",
  });
  f.state.failWith = new Error("Location services are not enabled");
  expect(await geo.getCurrentPosition()).toEqual({
    status: "unavailable",
    reason: "failed",
  });
});

test("push readiness: states, registration, failure, and payload filtering", async () => {
  const f = fake();
  const push = new CapacitorPushReadiness(f.bridge, 50);
  expect(await push.getPermissionState()).toBe("prompt");
  expect(await push.register()).toEqual({
    status: "unavailable",
    reason: "permission-denied",
  });
  expect(await push.requestPermission()).toEqual({
    status: "ok",
    value: "granted",
  });
  expect(await push.register()).toEqual({
    status: "ok",
    value: { token: "fake-token" },
  });
  expect(f.registration.listeners.size).toBe(0);

  f.state.pushRegisterFails = true;
  expect((await push.register()).status).toBe("unavailable");

  f.state.pushRegisterFails = false;
  f.state.pushToken = undefined;
  expect(await push.register()).toEqual({
    status: "unavailable",
    reason: "failed",
  });

  const seen: unknown[] = [];
  const off = push.onNotificationReceived((p) => seen.push(p));
  await tick();
  f.notification.emit({
    notificationId: "n1",
    resourceType: "reservation",
    resourceId: "r1",
    title: "leak",
    address: "12 Private Rd",
  });
  f.notification.emit({ title: "no id" });
  expect(seen).toEqual([
    { notificationId: "n1", resourceType: "reservation", resourceId: "r1" },
  ]);
  off();
  expect(f.notification.listeners.size).toBe(0);

  f.state.available.delete("PushNotifications");
  expect(await push.getPermissionState()).toBe("unsupported");
});

test("lifecycle maps app state and back button, removing native listeners once", async () => {
  const f = fake();
  const lifecycle = new CapacitorLifecycle(f.bridge);
  const events: string[] = [];
  const off = lifecycle.onEvent((e) => events.push(e));
  const back = vi.fn();
  const offBack = lifecycle.onBackRequest(back);
  await tick();
  f.appState.emit(false);
  f.appState.emit(true);
  f.back.emit(undefined);
  expect(events).toEqual(["background", "pause", "foreground", "resume"]);
  expect(back).toHaveBeenCalledOnce();
  off();
  off();
  offBack();
  expect(f.appState.removed).toBe(1);
  expect(f.back.removed).toBe(1);
});

test("unsubscribing before the native handle arrives still removes the listener", async () => {
  const f = fake();
  const lifecycle = new CapacitorLifecycle(f.bridge);
  lifecycle.onEvent(() => undefined)();
  await tick();
  expect(f.appState.listeners.size).toBe(0);
});

test("property: toPushPayload never returns a field outside the allowed three", () => {
  fc.assert(
    fc.property(fc.anything(), (data) => {
      const payload = toPushPayload(data);
      if (payload) {
        expect(
          Object.keys(payload).every((k) =>
            ["notificationId", "resourceType", "resourceId"].includes(k),
          ),
        ).toBe(true);
        expect(payload.notificationId.length).toBeGreaterThan(0);
      }
    }),
  );
});

test("property: mapNativeError returns a closed reason and never the native message", () => {
  fc.assert(
    fc.property(fc.string(), (message) => {
      const reason = mapNativeError(new Error(message));
      expect(["cancelled", "permission-denied", "failed"]).toContain(reason);
    }),
  );
});

test("the real loader builds every capacitor-provided port without a native runtime", async () => {
  const impl = await loadCapacitorImplementation();
  expect(Object.keys(impl).sort()).toEqual([
    "camera",
    "externalLinks",
    "geolocation",
    "lifecycle",
    "networkStatus",
    "permissions",
    "preferences",
    "pushReadiness",
    "secureStorage",
  ]);
  // Not a native platform here, so the keystore plugin does not count and nothing persists.
  expect(impl.secureStorage?.securityLevel).toBe("none");
});

test("secure storage uses the keystore bridge and rejects unsafe keys and oversized values", async () => {
  const f = fake();
  const store = new CapacitorSecureStorage(f.bridge);
  expect(store.securityLevel).toBe("os-keystore");
  expect(await store.set("auth.session", "v")).toEqual({
    status: "ok",
    value: true,
  });
  expect(f.state.secure.get("auth.session")).toBe("v");
  expect(f.state.prefs.size).toBe(0);
  expect(await store.get("auth.session")).toEqual({ status: "ok", value: "v" });
  expect(await store.remove("auth.session")).toEqual({
    status: "ok",
    value: true,
  });
  expect(await store.get("auth.session")).toEqual({
    status: "ok",
    value: null,
  });
  for (const key of ["", "A", "../x", "a/b", "x".repeat(65)]) {
    expect(await store.set(key, "v")).toEqual({
      status: "unavailable",
      reason: "disallowed",
    });
  }
  expect(await store.set("k", "x".repeat(4097))).toEqual({
    status: "unavailable",
    reason: "disallowed",
  });
  f.state.failWith = new Error("keystore says secret=abc");
  expect(await store.get("k")).toEqual({
    status: "unavailable",
    reason: "failed",
  });
});

test("secure storage without the native plugin persists nothing", async () => {
  const f = fake();
  f.state.secureAvailable = false;
  const store = new CapacitorSecureStorage(f.bridge);
  expect(store.securityLevel).toBe("none");
  expect(await store.set("k", "v")).toEqual({
    status: "unavailable",
    reason: "unsupported-platform",
  });
  expect(await store.get("k")).toEqual({
    status: "unavailable",
    reason: "unsupported-platform",
  });
  expect(f.state.secure.size).toBe(0);
});
