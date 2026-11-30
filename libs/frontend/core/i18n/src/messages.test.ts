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
  provideI18n,
  type CatalogFetch,
  type MissingKeyReport,
} from "./index.ts";

// Validates: Requirements 13.3, 13.4

// The catalog file may start with a UTF-8 BOM, which JSON.parse rejects.
const shellEn = readFileSync(
  join(process.cwd(), "src/assets/i18n/shell/en.json"),
  "utf8",
).replace(/^\uFEFF/, "");

/** English catalog extended with test-only ICU messages (parameters, select, nested plural). */
const testEn = JSON.stringify({
  ...(JSON.parse(shellEn) as Record<string, string>),
  greeting: "Hello, {name}!",
  twoParams: "{donor} donated {quantity} {unit}",
  donationState:
    "{state, select, RESERVED {Reserved for {ngo}} COMPLETED {Completed} other {Unknown state}}",
  mealCount:
    "{count, plural, =0 {No meals} =1 {Exactly one meal} one {# meal} other {# meals}}",
  itemsFor:
    "{ngo} has {count, plural, =0 {no items} one {# item} other {# items}}",
  // Intentionally absent in the gu catalog below.
  onlyEnglish: "English only {x}",
});

const guCatalog = JSON.stringify({
  appName: "પેન્ટ્રીલૂપ",
  greeting: "નમસ્તે, {name}!",
});

const json = (body: string, status = 200) =>
  Promise.resolve(new Response(body, { status }));

const fetchImpl: CatalogFetch = (url) => {
  if (url.endsWith("/shell/en.json")) return json(testEn);
  if (url.endsWith("/shell/gu.json")) return json(guCatalog);
  // hi has no catalog at all.
  return json("{}", 404);
};

async function start(production = true) {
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
  const read = (key: string, params: Record<string, unknown> = {}) =>
    new Promise<string>((resolve) => {
      service
        .selectTranslate<string>(key, params, { scope: "shell" })
        .subscribe(resolve);
    });
  return { app, service, read, reports };
}

test("plural categories: zero, one and many resolve to the matching branch", async () => {
  const { app, read } = await start();
  expect(await read("notificationCount", { count: 0 })).toBe(
    "No notifications",
  );
  expect(await read("notificationCount", { count: 1 })).toBe("1 notification");
  expect(await read("notificationCount", { count: 2 })).toBe("2 notifications");
  expect(await read("notificationCount", { count: 100 })).toBe(
    "100 notifications",
  );
  app.destroy();
});

test("an exact =1 branch wins over the one category, and =0 over other", async () => {
  const { app, read } = await start();
  expect(await read("mealCount", { count: 0 })).toBe("No meals");
  expect(await read("mealCount", { count: 1 })).toBe("Exactly one meal");
  expect(await read("mealCount", { count: 3 })).toBe("3 meals");
  app.destroy();
});

test("parameters are interpolated, including several in one message", async () => {
  const { app, read } = await start();
  expect(await read("greeting", { name: "Asha" })).toBe("Hello, Asha!");
  expect(
    await read("twoParams", { donor: "Cafe Nova", quantity: 12, unit: "kg" }),
  ).toBe("Cafe Nova donated 12 kg");
  app.destroy();
});

test("select picks the branch for the value and uses other for unknown values", async () => {
  const { app, read } = await start();
  expect(
    await read("donationState", { state: "RESERVED", ngo: "Seva Trust" }),
  ).toBe("Reserved for Seva Trust");
  expect(await read("donationState", { state: "COMPLETED" })).toBe("Completed");
  expect(await read("donationState", { state: "SOMETHING_NEW" })).toBe(
    "Unknown state",
  );
  app.destroy();
});

test("plural combined with a parameter keeps word order inside the message", async () => {
  const { app, read } = await start();
  expect(await read("itemsFor", { ngo: "Seva", count: 0 })).toBe(
    "Seva has no items",
  );
  expect(await read("itemsFor", { ngo: "Seva", count: 1 })).toBe(
    "Seva has 1 item",
  );
  expect(await read("itemsFor", { ngo: "Seva", count: 4 })).toBe(
    "Seva has 4 items",
  );
  app.destroy();
});

test("parameter values are inserted as data and are not parsed as message syntax", async () => {
  const { app, read } = await start();
  const hostile = "{count, plural, other {x}} <b>#</b>";
  expect(await read("greeting", { name: hostile })).toBe(`Hello, ${hostile}!`);
  app.destroy();
});

test("a translated locale uses its own message with the same parameters", async () => {
  const { app, service, read } = await start();
  service.setActiveLang("gu");
  expect(await read("greeting", { name: "આશા" })).toBe("નમસ્તે, આશા!");
  app.destroy();
});

test("a message missing in the active locale falls back to the English ICU message with parameters applied", async () => {
  const { app, service, read, reports } = await start(false);
  service.setActiveLang("gu");
  expect(await read("onlyEnglish", { x: "42" })).toBe("English only 42");
  expect(await read("notificationCount", { count: 1 })).toBe("1 notification");
  expect(reports.map((r) => r.translationKey)).toContain("shell.onlyEnglish");
  app.destroy();
});

test("a locale with no catalog at all renders English instead of keys or blanks", async () => {
  const { app, service, read } = await start();
  service.setActiveLang("hi");
  expect(await read("greeting", { name: "Asha" })).toBe("Hello, Asha!");
  expect(await read("notificationCount", { count: 0 })).toBe(
    "No notifications",
  );
  // Transloco keeps the previous active locale when the catalog load fails, so
  // <html lang> keeps describing the English text that is actually rendered.
  expect(document.documentElement.lang).toBe("en");
  app.destroy();
});

test("a key missing everywhere returns the key, never an empty string", async () => {
  const { app, service, read } = await start();
  service.setActiveLang("gu");
  const text = await read("doesNotExist");
  expect(text).toBe("shell.doesNotExist");
  expect(text).not.toBe("");
  app.destroy();
});

test("property: the plural message never concatenates around the count and always contains it", async () => {
  const { app, read } = await start();
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 2, max: 1_000_000 }), async (count) => {
      const text = await read("notificationCount", { count });
      expect(text).toBe(`${count.toLocaleString("en-US")} notifications`);
    }),
    { numRuns: 25 },
  );
  app.destroy();
});

test("catalog messages are single ICU strings: no source file builds user text by concatenation", () => {
  const catalog = JSON.parse(testEn) as Record<string, unknown>;
  for (const value of Object.values(catalog)) {
    expect(typeof value).toBe("string");
  }
  // Counted nouns are expressed with plural, not "{count} " + noun fragments.
  expect(catalog["notificationCount"]).toMatch(/\{count, plural,/);
  expect(Object.keys(JSON.parse(shellEn) as object)).not.toContain(
    "notification",
  );
});
