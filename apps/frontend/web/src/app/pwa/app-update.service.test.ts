// PL-001 task 31.2, Requirements 22.3, 22.4, 22.5, 23.8.
import { TestBed } from "@angular/core/testing";
import { NavigationEnd, Router } from "@angular/router";
import { SwUpdate } from "@angular/service-worker";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { Subject } from "rxjs";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { initAngularTestEnvironment } from "../../test-setup.ts";
import {
  APP_UPDATE_CHECK_INTERVAL_MS,
  AppUpdateService,
  PAGE_RELOADER,
} from "./app-update.service.ts";

class FakeSwUpdate {
  isEnabled = true;
  readonly versionUpdates = new Subject<{ type: string }>();
  readonly unrecoverable = new Subject<{ type: string; reason: string }>();
  readonly checkForUpdate = vi.fn(() => Promise.resolve(false));
  readonly activateUpdate = vi.fn(() => Promise.resolve(true));
}

const restorable = {
  userId: "u-1",
  memberships: [
    {
      organizationId: "org-1",
      organizationType: "NGO" as const,
      role: "NGO_ADMIN" as const,
      organizationStatus: "VERIFIED" as const,
    },
  ],
  activeOrganizationId: "org-1",
};

let sw: FakeSwUpdate;
let reload: ReturnType<typeof vi.fn>;
let adapter: ReturnType<typeof createFakeAuthAdapter>;
let routerEvents: Subject<unknown>;

beforeAll(() => {
  initAngularTestEnvironment();
});

beforeEach(() => {
  vi.useFakeTimers();
  sw = new FakeSwUpdate();
  reload = vi.fn();
  adapter = createFakeAuthAdapter({ restorable });
  routerEvents = new Subject();
  TestBed.configureTestingModule({
    providers: [
      { provide: SwUpdate, useValue: sw },
      { provide: PAGE_RELOADER, useValue: reload },
      { provide: AUTH_ADAPTER, useValue: adapter },
      { provide: APP_UPDATE_CHECK_INTERVAL_MS, useValue: 1000 },
      { provide: Router, useValue: { events: routerEvents } },
    ],
  });
});

afterEach(() => {
  document.body.innerHTML = "";
  TestBed.resetTestingModule();
  vi.useRealTimers();
});

function start(): AppUpdateService {
  const service = TestBed.inject(AppUpdateService);
  service.start();
  return service;
}

test("checks for an update on the configured interval", async () => {
  start();
  await vi.advanceTimersByTimeAsync(2500);
  expect(sw.checkForUpdate).toHaveBeenCalledTimes(2);
});

test("checks for an update when the page returns to the foreground", () => {
  start();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(sw.checkForUpdate).toHaveBeenCalledTimes(1);
});

test("does nothing when the Service_Worker is disabled", async () => {
  sw.isEnabled = false;
  start();
  await vi.advanceTimersByTimeAsync(5000);
  expect(sw.checkForUpdate).not.toHaveBeenCalled();
});

test("a ready version only raises the notice and does not reload", () => {
  const service = start();
  sw.versionUpdates.next({ type: "VERSION_DETECTED" });
  expect(service.updateReady()).toBe(false);
  sw.versionUpdates.next({ type: "VERSION_READY" });
  expect(service.updateReady()).toBe(true);
  expect(sw.activateUpdate).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

test("user action activates the update and reloads", async () => {
  const service = start();
  sw.versionUpdates.next({ type: "VERSION_READY" });
  await service.applyUpdate();
  expect(sw.activateUpdate).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);
});

test("user action is refused while a form has unsaved input", async () => {
  const service = start();
  document.body.innerHTML = '<form class="ng-dirty"></form>';
  sw.versionUpdates.next({ type: "VERSION_READY" });
  await service.applyUpdate();
  expect(reload).not.toHaveBeenCalled();
  expect(service.blockedByUnsavedInput()).toBe(true);
});

test("an unrecoverable state raises the reload prompt, and the user reloads", () => {
  const service = start();
  sw.unrecoverable.next({ type: "UNRECOVERABLE_STATE", reason: "x" });
  expect(service.unrecoverable()).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  service.reloadNow();
  expect(reload).toHaveBeenCalledTimes(1);
});

test("a ready update is applied after sign-out once the sign-in page shows", async () => {
  const service = start();
  await adapter.restoreSession();
  sw.versionUpdates.next({ type: "VERSION_READY" });
  await adapter.logout();
  expect(reload).not.toHaveBeenCalled();
  routerEvents.next(new NavigationEnd(1, "/login", "/login"));
  await vi.advanceTimersByTimeAsync(0);
  expect(service.updateReady()).toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);
});
