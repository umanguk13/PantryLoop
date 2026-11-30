import { expect, test } from "vitest";
import { createFakeCapacitorBridge } from "../testing/capacitor-fake-bridge.ts";
import {
  runPermissionFlow,
  type PermissionFlowUi,
} from "../permission-flow.ts";
import { CapacitorPermissions } from "./capacitor-adapters.ts";

function setup() {
  const f = createFakeCapacitorBridge();
  const port = new CapacitorPermissions(f.bridge);
  const log: string[] = [];
  const ui = (rationale: boolean, settings: boolean): PermissionFlowUi => ({
    showRationale: () => {
      // The OS prompt must not have happened yet.
      log.push(`rationale(requests=${f.state.permissionRequests.length})`);
      return Promise.resolve(rationale);
    },
    offerSettings: () => {
      log.push("settings-offer");
      return Promise.resolve(settings);
    },
  });
  return { f, port, log, ui };
}

test("maps native states and reports unsupported when the plugin is missing", async () => {
  const { f, port } = setup();
  expect(await port.check("camera")).toEqual({ status: "ok", value: "prompt" });
  f.state.permissions.camera = "prompt-with-rationale";
  expect(await port.check("camera")).toEqual({ status: "ok", value: "denied" });
  f.state.permissions.camera = "denied";
  expect(await port.check("camera")).toEqual({
    status: "ok",
    value: "permanently-denied",
  });
  f.state.available.delete("Geolocation");
  expect(await port.check("geolocation")).toEqual({
    status: "unavailable",
    reason: "unsupported-platform",
  });
});

test("request classifies a refusal as retryable or permanent and never prompts when the OS would ignore it", async () => {
  const { f, port } = setup();
  f.state.permissionOutcome.camera = "prompt-with-rationale";
  expect(await port.request("camera")).toEqual({
    status: "ok",
    value: "denied",
  });
  f.state.permissionOutcome.camera = "denied";
  expect(await port.request("camera")).toEqual({
    status: "ok",
    value: "permanently-denied",
  });
  expect(f.state.permissionRequests).toEqual(["camera", "camera"]);
  // Permanently denied now: no further OS call.
  await port.request("camera");
  expect(f.state.permissionRequests).toHaveLength(2);
  f.state.failWith = new Error("boom");
  expect(await port.request("geolocation")).toEqual({
    status: "unavailable",
    reason: "failed",
  });
});

test("openSettings uses the bridge, and reports unsupported without it", async () => {
  const { f, port } = setup();
  expect(await port.openSettings()).toEqual({ status: "ok", value: true });
  expect(f.state.settingsOpened).toBe(1);
  f.state.settingsAvailable = false;
  expect(await port.openSettings()).toEqual({
    status: "unavailable",
    reason: "unsupported-platform",
  });
});

test("flow: rationale precedes the OS prompt, and a declined rationale skips it", async () => {
  const { f, port, log, ui } = setup();
  expect(await runPermissionFlow(port, "camera", ui(true, false))).toEqual({
    kind: "granted",
  });
  expect(log).toEqual(["rationale(requests=0)"]);

  const declined = setup();
  expect(
    await runPermissionFlow(declined.port, "camera", declined.ui(false, false)),
  ).toEqual({ kind: "rationale-declined" });
  expect(declined.f.state.permissionRequests).toHaveLength(0);
  expect(f.state.permissionRequests).toEqual(["camera"]);
});

test("flow: denied is retryable, permanent denial offers and opens settings", async () => {
  const a = setup();
  a.f.state.permissionOutcome.geolocation = "prompt-with-rationale";
  expect(
    await runPermissionFlow(a.port, "geolocation", a.ui(true, true)),
  ).toEqual({
    kind: "denied",
  });
  expect(a.f.state.settingsOpened).toBe(0);

  const b = setup();
  b.f.state.permissions.notifications = "denied";
  expect(
    await runPermissionFlow(b.port, "notifications", b.ui(true, true)),
  ).toEqual({ kind: "permanently-denied", settingsOpened: true });
  expect(b.log).toEqual(["settings-offer"]);
  expect(b.f.state.permissionRequests).toHaveLength(0);

  const c = setup();
  c.f.state.permissions.notifications = "denied";
  expect(
    await runPermissionFlow(c.port, "notifications", c.ui(true, false)),
  ).toEqual({ kind: "permanently-denied", settingsOpened: false });
  expect(c.f.state.settingsOpened).toBe(0);

  const d = setup();
  d.f.state.permissions.camera = "denied";
  d.f.state.settingsAvailable = false;
  expect(await runPermissionFlow(d.port, "camera", d.ui(true, true))).toEqual({
    kind: "permanently-denied",
    settingsOpened: false,
  });
});

test("flow: an already granted permission shows nothing", async () => {
  const { f, port, log, ui } = setup();
  f.state.permissions.camera = "granted";
  expect(await runPermissionFlow(port, "camera", ui(true, true))).toEqual({
    kind: "granted",
  });
  expect(log).toEqual([]);
});
