// Validates: Requirements 8.1, 8.6, 8.7
import { ApplicationInitStatus, Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router, type Routes } from "@angular/router";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import { I18N_CATALOG_FETCH } from "@pantryloop/frontend/core/i18n";
import {
  TELEMETRY,
  createRedactingTelemetry,
} from "@pantryloop/frontend/core/platform";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { initAngularTestEnvironment } from "../../test-setup.ts";
import { diskCatalogFetch } from "../../test-support/disk-catalog-fetch.ts";
import { AppComponent } from "../app.component.ts";
import { createAppConfig } from "../app.config.ts";
import { ShellLayoutComponent } from "../shell-layout.component.ts";
import { correlationIdFor } from "./global-error-handler.ts";

const SECRET_MESSAGE =
  "failed for jane.doe@example.com phone +91 98765 43210 token=abc123secret";

const runtimeConfig: RuntimeConfig = {
  apiBaseUrl: "https://api.example.test",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
};

let constructorShouldThrow = true;

@Component({ selector: "pl-test-ctor-throws", standalone: true, template: "" })
class ConstructorThrowsComponent {
  constructor() {
    if (constructorShouldThrow) throw new Error(SECRET_MESSAGE);
  }
}

@Component({
  selector: "pl-test-click-throws",
  standalone: true,
  template: `<button id="boom" (click)="boom()">Boom</button>`,
})
class ClickThrowsComponent {
  protected boom(): void {
    const error = new Error(SECRET_MESSAGE);
    error.stack = "Error: stack-trace-marker\n    at secret (file.ts:1:1)";
    throw error;
  }
}

@Component({
  selector: "pl-test-ok",
  standalone: true,
  template: `<p id="ok-page">Fine</p>`,
})
class OkComponent {}

const testRoutes: Routes = [
  {
    path: "",
    component: ShellLayoutComponent,
    children: [
      { path: "ok", component: OkComponent },
      { path: "ctor", component: ConstructorThrowsComponent },
      { path: "click", component: ClickThrowsComponent },
    ],
  },
];

beforeAll(() => {
  initAngularTestEnvironment();
});

afterEach(() => {
  TestBed.resetTestingModule();
  constructorShouldThrow = true;
});

async function start() {
  const events: Record<string, unknown>[] = [];
  TestBed.configureTestingModule({
    rethrowApplicationErrors: false,
    providers: [
      ...(createAppConfig(runtimeConfig).providers ?? []),
      { provide: I18N_CATALOG_FETCH, useValue: diskCatalogFetch },
      { provide: AUTH_ADAPTER, useValue: createFakeAuthAdapter({}) },
      {
        provide: TELEMETRY,
        useValue: createRedactingTelemetry((e) => events.push({ ...e })),
      },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const router = TestBed.inject(Router);
  router.resetConfig(testRoutes);
  const fixture = TestBed.createComponent(AppComponent);
  const settle = async (): Promise<HTMLElement> => {
    for (let i = 0; i < 6; i += 1) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
    return fixture.nativeElement as HTMLElement;
  };
  const go = async (url: string): Promise<HTMLElement> => {
    await router.navigateByUrl(url).catch(() => false);
    return settle();
  };
  return { go, settle, router, events };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

function expectNoticeOnly(host: HTMLElement): string {
  const notice = host.querySelector("pl-error-notice");
  expect(notice).not.toBeNull();
  const reference = host.querySelector(
    '[data-testid="support-reference"]',
  )?.textContent;
  expect(reference).toMatch(UUID);
  const text = notice?.textContent ?? "";
  expect(text).not.toContain("jane.doe");
  expect(text).not.toContain("98765");
  expect(text).not.toContain("abc123secret");
  expect(text).not.toContain("stack-trace-marker");
  expect(text).not.toMatch(/\bat\s+\S+\s+\(/);
  expect(text).not.toContain("Error:");
  return reference ?? "";
}

function expectShellUsable(host: HTMLElement): void {
  expect(host.querySelector("pl-shell")).not.toBeNull();
  expect(host.querySelector("nav.pl-shell__nav")).not.toBeNull();
  expect(host.querySelector("a.pl-shell__brand")).not.toBeNull();
  expect(host.querySelector("main")).not.toBeNull();
}

test("an error thrown while a routed component is created shows the notice in the outlet and keeps the Shell usable", async () => {
  const { go, router, events } = await start();
  const host = await go("/ctor");
  expectShellUsable(host);
  expect(host.querySelector("main pl-error-notice")).not.toBeNull();
  expect(host.querySelector("main router-outlet")).toBeNull();
  const reference = expectNoticeOnly(host);
  // The failing route did not stick: navigation elsewhere still works and clears the notice.
  expect(events).toHaveLength(1);
  expect(events[0]?.["correlationId"]).toBe(reference);
  const after = await go("/ok");
  expect(router.url).toBe("/ok");
  expect(after.querySelector("pl-error-notice")).toBeNull();
  expect(after.querySelector("#ok-page")).not.toBeNull();
  expectShellUsable(after);
});

test("a runtime error in routed component code is contained to the outlet", async () => {
  const { go, settle, events } = await start();
  const host = await go("/click");
  expect(host.querySelector("#boom")).not.toBeNull();
  (host.querySelector("#boom") as HTMLButtonElement).click();
  await settle();
  expectShellUsable(host);
  expect(host.querySelector("main pl-error-notice")).not.toBeNull();
  expect(host.querySelector("#boom")).toBeNull();
  const reference = expectNoticeOnly(host);
  expect(events).toHaveLength(1);
  expect(events[0]?.["correlationId"]).toBe(reference);
});

test("telemetry gets one redacted ui-error event with a route template and no private text", async () => {
  const { go, events } = await start();
  await go("/ctor");
  expect(events).toHaveLength(1);
  const event = events[0] ?? {};
  expect(event["type"]).toBe("ui-error");
  expect(event["routeTemplate"]).toMatch(/^\/[A-Za-z:/-]*$/);
  expect(event["errorName"]).toBe("Error");
  const serialized = JSON.stringify(event);
  expect(serialized).not.toContain("jane.doe@example.com");
  expect(serialized).not.toContain("98765 43210");
  expect(serialized).not.toContain("abc123secret");
  expect(serialized).not.toContain("stack");
});

test("retry re-runs the same route and clears the notice when it succeeds", async () => {
  const { go, settle, router } = await start();
  let host = await go("/ctor");
  expectNoticeOnly(host);
  constructorShouldThrow = false;
  const retry = [...host.querySelectorAll("pl-error-notice button")].find((b) =>
    b.textContent?.includes("Try again"),
  ) as HTMLButtonElement | undefined;
  expect(retry).toBeDefined();
  retry?.click();
  host = await settle();
  expect(host.querySelector("pl-error-notice")).toBeNull();
  expect(host.querySelector("pl-test-ctor-throws")).not.toBeNull();
  expect(router.url).toBe("/ctor");
  expect(router.url).not.toMatch(/[?#]/);
  expectShellUsable(host);
});

test("a failing retry shows a new notice with a new correlation id", async () => {
  const { go, settle } = await start();
  let host = await go("/ctor");
  const first = expectNoticeOnly(host);
  (
    [...host.querySelectorAll("pl-error-notice button")].find((b) =>
      b.textContent?.includes("Try again"),
    ) as HTMLButtonElement
  ).click();
  host = await settle();
  const second = expectNoticeOnly(host);
  expect(second).not.toBe(first);
  expectShellUsable(host);
});

test("the copy button writes only the correlation id to the clipboard", async () => {
  const { go, settle } = await start();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(window.navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  let host = await go("/ctor");
  const reference = expectNoticeOnly(host);
  (
    [...host.querySelectorAll("pl-error-notice button")].find((b) =>
      b.textContent?.includes("Copy reference"),
    ) as HTMLButtonElement
  ).click();
  host = await settle();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(reference);
  expect(host.querySelector(".pl-error-notice__copied")?.textContent).toContain(
    "Reference copied",
  );
});

test("correlationIdFor keeps a safe ApiError id and replaces anything else", () => {
  const apiError = {
    kind: "internal",
    code: "INTERNAL_ERROR",
    retryable: false,
    i18nKey: "ui.errors.internal",
    correlationId: "corr-1234567890",
  };
  expect(correlationIdFor(apiError)).toBe("corr-1234567890");
  expect(
    correlationIdFor({ ...apiError, correlationId: "jane@example.com" }),
  ).toMatch(UUID);
  expect(correlationIdFor(new Error("x"))).toMatch(UUID);
});
