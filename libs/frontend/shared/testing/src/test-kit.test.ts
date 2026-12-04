import { describe, expect, test } from "vitest";
import { runPlatformPortContract } from "@pantryloop/frontend/core/platform/testing";
import {
  FAKE_CLOCK_START,
  createFakeClock,
  createFakePlatformPorts,
  createIdGenerator,
  expectNoAxeViolations,
  runAxe,
} from "./index.ts";

// Validates: Requirements 30.2

runPlatformPortContract("shared/testing fakes", () =>
  createFakePlatformPorts(),
);

describe("deterministic clock and ids", () => {
  test("clock starts fixed, advances only on request, and rejects negative steps", () => {
    const clock = createFakeClock();
    expect(clock.now()).toBe(FAKE_CLOCK_START);
    expect(clock.nowIso()).toBe("2025-01-01T00:00:00.000Z");
    clock.advance(1500);
    expect(clock.now()).toBe(FAKE_CLOCK_START + 1500);
    expect(() => clock.advance(-1)).toThrow(RangeError);
  });

  test("id generators produce the same sequence and reset", () => {
    const a = createIdGenerator();
    const b = createIdGenerator();
    const first = [a.next(), a.next()];
    expect(first).toEqual([b.next(), b.next()]);
    expect(first[0]).toBe("00000000-0000-4000-8000-000000000001");
    a.reset();
    expect(a.next()).toBe(first[0]);
  });
});

describe("fake platform ports controls", () => {
  test("network status notifies on change only and stops after unsubscribe", () => {
    const { networkStatus } = createFakePlatformPorts();
    const seen: boolean[] = [];
    const off = networkStatus.onChange((o) => seen.push(o));
    networkStatus.setOnline(true);
    networkStatus.setOnline(false);
    off();
    networkStatus.setOnline(true);
    expect(seen).toEqual([false]);
  });

  test("camera and geolocation report unsupported when unavailable", async () => {
    const { camera, geolocation } = createFakePlatformPorts();
    camera.available = false;
    geolocation.available = false;
    expect(await camera.takePhoto()).toEqual({
      status: "unavailable",
      reason: "unsupported-platform",
    });
    expect(await geolocation.getCurrentPosition()).toEqual({
      status: "unavailable",
      reason: "unsupported-platform",
    });
  });

  test("external links record only https URLs", async () => {
    const { externalLinks } = createFakePlatformPorts();
    await externalLinks.open("https://example.org/a");
    await externalLinks.open("http://example.org/b");
    expect(externalLinks.opened).toEqual(["https://example.org/a"]);
  });

  test("permissions move prompt to the configured outcome", async () => {
    const { permissions } = createFakePlatformPorts();
    permissions.requestOutcome = "denied";
    expect(await permissions.request("camera")).toEqual({
      status: "ok",
      value: "denied",
    });
    expect(await permissions.check("camera")).toEqual({
      status: "ok",
      value: "denied",
    });
  });
});

describe("axe helper", () => {
  test("reports a violation for an image without alternative text", async () => {
    const host = document.createElement("div");
    host.innerHTML = '<img src="x.png">';
    document.body.append(host);
    const violations = await runAxe(host);
    host.remove();
    expect(violations.map((v) => v.id)).toContain("image-alt");
  });

  test("passes accessible markup and throws a readable error otherwise", async () => {
    const host = document.createElement("div");
    host.innerHTML =
      '<main><h1>Title</h1><button type="button">Save</button></main>';
    document.body.append(host);
    await expect(expectNoAxeViolations(host)).resolves.toBeUndefined();
    host.innerHTML = '<button type="button"></button>';
    await expect(expectNoAxeViolations(host)).rejects.toThrow(/button-name/);
    host.remove();
  });
});
