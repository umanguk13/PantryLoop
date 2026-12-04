import "@angular/compiler";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TranslocoService } from "@jsverse/transloco";
import { createApplication } from "@angular/platform-browser";
import { expect, test } from "vitest";
import fc from "fast-check";
import {
  I18N_CATALOG_FETCH,
  I18N_MISSING_KEY_SINK,
  createLanguageSelectorModel,
  provideI18n,
  resolveSelectableLocale,
  selectableLocales,
  type CatalogFetch,
  type MissingKeyReport,
} from "./index.ts";

const shellEn = readFileSync(
  join(process.cwd(), "src/assets/i18n/shell/en.json"),
  "utf8",
);

const json = (body: string, status = 200) =>
  Promise.resolve(new Response(body, { status }));

const fetchImpl: CatalogFetch = (url) => {
  if (url.endsWith("/shell/en.json")) return json(shellEn);
  if (url.endsWith("/shell/gu.json")) {
    return json(JSON.stringify({ appName: "પેન્ટ્રીલૂપ" }));
  }
  return json("{}", 404);
};

async function start(production: boolean) {
  const reports: MissingKeyReport[] = [];
  const app = await createApplication({
    providers: [
      provideI18n({ production }),
      { provide: I18N_CATALOG_FETCH, useValue: fetchImpl },
      {
        provide: I18N_MISSING_KEY_SINK,
        useValue: (r: MissingKeyReport) => reports.push(r),
      },
    ],
  });
  const service = app.injector.get(TranslocoService);
  const read = (key: string) =>
    new Promise<string>((resolve) => {
      service
        .selectTranslate<string>(key, {}, { scope: "shell" })
        .subscribe(resolve);
    });
  return { app, service, read, reports };
}

test("non-production: a key missing in gu resolves from English and is reported once", async () => {
  const { app, service, read, reports } = await start(false);
  service.setActiveLang("gu");
  expect(await read("skipToContent")).toBe("Skip to main content");
  expect(await read("skipToContent")).toBe("Skip to main content");
  expect(reports).toEqual([
    { translationKey: "shell.skipToContent", locale: "gu" },
  ]);
  app.destroy();
});

test("a key present in the active locale is not reported", async () => {
  const { app, service, read, reports } = await start(false);
  service.setActiveLang("gu");
  expect(await read("appName")).toBe("પેન્ટ્રીલૂપ");
  expect(reports).toEqual([]);
  app.destroy();
});

test("a key missing from English too is returned as is and reported for both locales", async () => {
  const { app, service, read, reports } = await start(false);
  service.setActiveLang("gu");
  expect(await read("noSuchKey")).toBe("shell.noSuchKey");
  expect(reports.map((r) => r.locale).sort()).toEqual(["en", "gu"]);
  app.destroy();
});

test("production: falls back to English and reports nothing", async () => {
  const { app, service, read, reports } = await start(true);
  service.setActiveLang("gu");
  expect(await read("skipToContent")).toBe("Skip to main content");
  expect(reports).toEqual([]);
  app.destroy();
});

test("a throwing sink does not break translation", async () => {
  const app = await createApplication({
    providers: [
      provideI18n({ production: false }),
      { provide: I18N_CATALOG_FETCH, useValue: fetchImpl },
      {
        provide: I18N_MISSING_KEY_SINK,
        useValue: () => {
          throw new Error("sink down");
        },
      },
    ],
  });
  const service = app.injector.get(TranslocoService);
  service.setActiveLang("gu");
  const text = await new Promise<string>((resolve) => {
    service
      .selectTranslate<string>("skipToContent", {}, { scope: "shell" })
      .subscribe(resolve);
  });
  expect(text).toBe("Skip to main content");
  app.destroy();
});

test("language selector lists only enabled, supported locales in configured order", () => {
  expect(createLanguageSelectorModel(["en", "gu"], "gu")).toEqual([
    { locale: "en", nativeName: "English", active: false },
    { locale: "gu", nativeName: "ગુજરાતી", active: true },
  ]);
  expect(selectableLocales(["hi", "fr", "hi", "en"])).toEqual(["hi", "en"]);
  expect(selectableLocales([])).toEqual(["en"]);
});

test("resolveSelectableLocale never returns a locale the selector hides", () => {
  expect(resolveSelectableLocale("hi", ["en", "gu"])).toBe("en");
  expect(resolveSelectableLocale("gu", ["en", "gu"])).toBe("gu");
  expect(resolveSelectableLocale("hi", ["gu"])).toBe("gu");
});

test("property: selector options are a subset of enabledLocales, unique and non-empty", () => {
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom("en", "gu", "hi", "fr", "xx")),
      (enabled) => {
        const options = createLanguageSelectorModel(enabled, "en");
        const locales = options.map((o) => o.locale);
        expect(locales.length).toBeGreaterThan(0);
        expect(new Set(locales).size).toBe(locales.length);
        if (enabled.some((l) => l === "en" || l === "gu" || l === "hi")) {
          for (const l of locales) expect(enabled).toContain(l);
        }
      },
    ),
  );
});
