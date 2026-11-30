import { afterEach, expect, test, vi } from "vitest";
import {
  createWebPlatformAdapters,
  WebExternalLinks,
  WebNetworkStatus,
  WebPreferences,
} from "./index.ts";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

test("secure storage reports none and persists nothing", async () => {
  const { secureStorage } = createWebPlatformAdapters();
  expect(secureStorage.securityLevel).toBe("none");
  expect(await secureStorage.set("k", "v")).toEqual({
    status: "unavailable",
    reason: "unsupported-platform",
  });
  expect(localStorage.length).toBe(0);
});

test("preferences accept allowlisted keys and refuse everything else", async () => {
  const prefs = new WebPreferences();
  expect(await prefs.set("theme", "dark")).toEqual({
    status: "ok",
    value: true,
  });
  expect(await prefs.get("theme")).toEqual({ status: "ok", value: "dark" });
  expect(await prefs.get("accessToken")).toEqual({
    status: "unavailable",
    reason: "disallowed",
  });
  expect(await prefs.set("token", "x")).toMatchObject({ reason: "disallowed" });
  expect(await prefs.set("locale", "a@b.co")).toMatchObject({
    reason: "disallowed",
  });
  expect(await prefs.remove("theme")).toEqual({ status: "ok", value: true });
  expect(await prefs.get("theme")).toEqual({ status: "ok", value: null });
});

test("preferences report failure instead of throwing when storage throws", async () => {
  const prefs = new WebPreferences(() => {
    throw new Error("blocked");
  });
  expect(await prefs.get("theme")).toMatchObject({ status: "unavailable" });
});

test("network status follows online and offline events and unsubscribes", () => {
  const net = new WebNetworkStatus();
  const seen: boolean[] = [];
  const off = net.onChange((o) => seen.push(o));
  window.dispatchEvent(new Event("offline"));
  window.dispatchEvent(new Event("online"));
  off();
  off();
  window.dispatchEvent(new Event("offline"));
  expect(seen).toEqual([false, true]);
  expect(typeof net.online).toBe("boolean");
});

test("external links open https only, with noopener", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const links = new WebExternalLinks();
  expect(await links.open("https://example.org/a")).toEqual({
    status: "ok",
    value: true,
  });
  expect(open).toHaveBeenCalledWith(
    "https://example.org/a",
    "_blank",
    "noopener,noreferrer",
  );
  for (const bad of [
    "http://example.org",
    "javascript:alert(1)",
    "not a url",
  ]) {
    expect(await links.open(bad)).toEqual({
      status: "unavailable",
      reason: "disallowed",
    });
  }
  expect(open).toHaveBeenCalledTimes(1);
});

test("push readiness is unsupported by default", async () => {
  const { pushReadiness } = createWebPlatformAdapters();
  expect(await pushReadiness.getPermissionState()).toBe("unsupported");
  expect(await pushReadiness.register()).toMatchObject({
    status: "unavailable",
  });
});

test("platform detection reports web and geolocation is unavailable without the API", async () => {
  const a = createWebPlatformAdapters();
  expect(a.platformDetection.detect().kind).toBe("web");
  expect(await a.geolocation.getCurrentPosition()).toMatchObject({
    status: "unavailable",
    reason: "unsupported-platform",
  });
  expect(a.windowInfo.getInfo().chromeInsetTop).toBe(0);
});
