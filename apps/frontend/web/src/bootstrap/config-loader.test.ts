import { expect, test } from "vitest";
import { CONFIG_URL, loadRuntimeConfig } from "./config-loader.ts";

// Requirements 4.1, 4.2, 4.7.
const valid = {
  apiBaseUrl: "https://api.example.test",
  environmentName: "staging",
  defaultLocale: "en",
  enabledLocales: ["en", "hi"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: { demo: true },
};

const json = (body: unknown, status = 200): typeof fetch =>
  (() =>
    Promise.resolve(
      new Response(JSON.stringify(body), { status }),
    )) as typeof fetch;

test("returns the validated config and fetches config.json with no-store", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const fetchFn = ((url: string, init?: RequestInit) => {
    seenUrl = url;
    seenInit = init;
    return Promise.resolve(new Response(JSON.stringify(valid)));
  }) as typeof fetch;
  const result = await loadRuntimeConfig({ fetchFn });
  expect(result).toEqual({ ok: true, config: valid });
  expect(seenUrl).toBe(CONFIG_URL);
  expect(seenInit?.cache).toBe("no-store");
});

test("rejects an invalid config with reason INVALID", async () => {
  const bad = { ...valid, apiBaseUrl: 42, extra: "SECRET-VALUE" };
  const result = await loadRuntimeConfig({ fetchFn: json(bad) });
  expect(result).toEqual({ ok: false, reason: "INVALID" });
  expect(JSON.stringify(result)).not.toContain("SECRET-VALUE");
});

test("rejects a body that is not JSON (for example an SPA fallback page)", async () => {
  const fetchFn = (() =>
    Promise.resolve(new Response("<html></html>"))) as typeof fetch;
  expect(await loadRuntimeConfig({ fetchFn })).toEqual({
    ok: false,
    reason: "INVALID",
  });
});

test("a 404 is MISSING and other HTTP errors are UNREACHABLE", async () => {
  expect(await loadRuntimeConfig({ fetchFn: json({}, 404) })).toEqual({
    ok: false,
    reason: "MISSING",
  });
  expect(await loadRuntimeConfig({ fetchFn: json({}, 503) })).toEqual({
    ok: false,
    reason: "UNREACHABLE",
  });
});

test("a network failure is UNREACHABLE", async () => {
  const fetchFn = (() =>
    Promise.reject(new TypeError("offline"))) as typeof fetch;
  expect(await loadRuntimeConfig({ fetchFn })).toEqual({
    ok: false,
    reason: "UNREACHABLE",
  });
});

test("a request that never settles times out, even if fetch ignores the abort signal", async () => {
  const fetchFn = (() =>
    new Promise<Response>(() => undefined)) as typeof fetch;
  expect(await loadRuntimeConfig({ fetchFn, timeoutMs: 20 })).toEqual({
    ok: false,
    reason: "TIMEOUT",
  });
});

test("never logs", async () => {
  const calls: unknown[] = [];
  const original = { ...console };
  for (const k of ["log", "info", "warn", "error", "debug"] as const) {
    console[k] = (...a: unknown[]) => void calls.push(a);
  }
  try {
    await loadRuntimeConfig({ fetchFn: json({ ...valid, apiBaseUrl: 1 }) });
    await loadRuntimeConfig({ fetchFn: json(valid) });
  } finally {
    Object.assign(console, original);
  }
  expect(calls).toEqual([]);
});
