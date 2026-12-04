import "@angular/compiler";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TranslocoService } from "@jsverse/transloco";
import { createApplication } from "@angular/platform-browser";
import { afterEach, expect, test, vi } from "vitest";
import {
  I18N_CATALOG_FETCH,
  provideI18n,
  provideI18nScope,
  ScopeCatalogLoader,
  type CatalogFetch,
} from "./index.ts";

// Vitest runs with the project directory as cwd (tools/testing/vitest.config.mjs).
const shellEn = readFileSync(
  join(process.cwd(), "src/assets/i18n/shell/en.json"),
  "utf8",
);

function jsonResponse(body: string, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(body, {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** Serves the real English shell catalog and a deliberately partial Gujarati one. */
function makeFetch() {
  const calls: string[] = [];
  const impl: CatalogFetch = (url) => {
    calls.push(url);
    if (url.endsWith("/shell/en.json")) return jsonResponse(shellEn);
    if (url.endsWith("/shell/gu.json")) {
      return jsonResponse(JSON.stringify({ appName: "પેન્ટ્રીલૂપ" }));
    }
    return jsonResponse("{}", 404);
  };
  return { calls, impl };
}

async function start(fetchImpl: CatalogFetch) {
  const app = await createApplication({
    providers: [
      provideI18n({ production: true }),
      { provide: I18N_CATALOG_FETCH, useValue: fetchImpl },
    ],
  });
  return { app, service: app.injector.get(TranslocoService) };
}

afterEach(() => {
  document.documentElement.removeAttribute("lang");
});

test("sets the document lang at start-up and on every locale change", async () => {
  const { app, service } = await start(makeFetch().impl);
  expect(document.documentElement.lang).toBe("en");
  service.setActiveLang("gu");
  expect(document.documentElement.lang).toBe("gu");
  service.setActiveLang("hi");
  expect(document.documentElement.lang).toBe("hi");
  app.destroy();
});

test("loads the English shell catalog lazily and formats ICU plurals", async () => {
  const fetcher = makeFetch();
  const { app, service } = await start(fetcher.impl);
  expect(fetcher.calls).toEqual([]);
  const text = (key: string, params = {}) =>
    new Promise<string>((resolve) => {
      service
        .selectTranslate<string>(key, params, { scope: "shell" })
        .subscribe(resolve);
    });
  expect(await text("appName")).toBe("PantryLoop");
  expect(await text("notificationCount", { count: 0 })).toBe(
    "No notifications",
  );
  expect(await text("notificationCount", { count: 1 })).toBe("1 notification");
  expect(await text("notificationCount", { count: 5 })).toBe("5 notifications");
  expect(fetcher.calls).toEqual(["assets/i18n/shell/en.json"]);
  app.destroy();
});

test("falls back to English for a key missing in the active locale", async () => {
  const { app, service } = await start(makeFetch().impl);
  service.setActiveLang("gu");
  const read = (key: string) =>
    new Promise<string>((resolve) => {
      service
        .selectTranslate<string>(key, {}, { scope: "shell" })
        .subscribe(resolve);
    });
  expect(await read("appName")).toBe("પેન્ટ્રીલૂપ");
  expect(await read("skipToContent")).toBe("Skip to main content");
  app.destroy();
});

test("the loader rejects unsupported locales and malformed scopes", async () => {
  const fetchImpl = vi.fn<CatalogFetch>(() => jsonResponse("{}"));
  const app = await createApplication({
    providers: [
      ScopeCatalogLoader,
      { provide: I18N_CATALOG_FETCH, useValue: fetchImpl },
    ],
  });
  const loader = app.injector.get(ScopeCatalogLoader);
  await expect(loader.getTranslation("fr")).rejects.toThrow("Unsupported");
  await expect(
    loader.getTranslation("../secret/en", { scope: "../secret" }),
  ).rejects.toThrow("Invalid translation scope");
  expect(fetchImpl).not.toHaveBeenCalled();
  app.destroy();
});

test("provideI18nScope returns the scope providers for a route", () => {
  expect(provideI18nScope("shell").length).toBeGreaterThan(0);
});
