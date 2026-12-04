import type { ApplicationConfig, Type } from "@angular/core";
import { afterEach, expect, test, vi } from "vitest";
import { renderConfigErrorPage } from "./config-error-page.ts";
import type { ConfigLoadResult } from "./config-loader.ts";
import { startApplication } from "./start-application.ts";

const config = {
  apiBaseUrl: "https://secret-host.example.test",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
} as const;

class Root {}
const appConfig: ApplicationConfig = { providers: [] };

afterEach(() => {
  document.body.replaceChildren();
});

test("bootstraps the Shell with the validated config on success", async () => {
  const bootstrap = vi.fn(() => Promise.resolve());
  const createConfig = vi.fn(() => appConfig);
  const started = await startApplication({
    loadConfig: () => Promise.resolve({ ok: true, config }),
    bootstrap,
    createConfig,
    root: Root as Type<unknown>,
  });
  expect(started).toBe(true);
  expect(createConfig).toHaveBeenCalledWith(config);
  expect(bootstrap).toHaveBeenCalledWith(Root, appConfig);
});

test.each(["MISSING", "UNREACHABLE", "TIMEOUT", "INVALID"] as const)(
  "%s config renders the error page and never bootstraps",
  async (reason) => {
    const bootstrap = vi.fn(() => Promise.resolve());
    const failure: ConfigLoadResult = { ok: false, reason };
    const started = await startApplication({
      loadConfig: () => Promise.resolve(failure),
      bootstrap,
      createConfig: () => appConfig,
      root: Root as Type<unknown>,
      renderError: () => renderConfigErrorPage(document),
    });
    expect(started).toBe(false);
    expect(bootstrap).not.toHaveBeenCalled();
    expect(document.querySelector("h1")).not.toBeNull();
  },
);

test("error page is accessible, static and contains no config values", () => {
  document.documentElement.lang = "gu";
  const reload = vi.fn();
  renderConfigErrorPage(document, { reload });

  expect(document.documentElement.lang).toBe("en");
  expect(document.querySelectorAll("h1")).toHaveLength(1);
  expect(document.querySelector("[role=alert]")?.textContent).toBeTruthy();

  const text = document.body.textContent ?? "";
  for (const value of [config.apiBaseUrl, "secret-host", "Asia/Kolkata"]) {
    expect(text).not.toContain(value);
  }
  expect(document.body.innerHTML).not.toContain("http");

  const retry = document.querySelector("a");
  expect(retry).not.toBeNull();
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  retry?.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
});
