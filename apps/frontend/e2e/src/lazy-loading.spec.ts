// Validates: Requirements 33.3
// First view of the production build with English: only the English catalogs (the active locale,
// which is also the fallback), only the Latin font files, and no code for routes that are not shown.
import { expect, test } from "@playwright/test";

const CONFIG = {
  apiBaseUrl: "http://localhost:3000",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en", "gu", "hi"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
};

test("first view fetches only the active locale catalogs, Latin fonts and no unused route chunks", async ({
  page,
}) => {
  const urls: string[] = [];
  page.on("request", (request) => urls.push(new URL(request.url()).pathname));
  await page.route("**/config.json", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(CONFIG),
    }),
  );
  await page.goto("/no-such-page");
  await expect(page.locator("main h1")).toBeVisible();
  await page.waitForLoadState("networkidle");

  const catalogs = urls.filter((u) => u.includes("/assets/i18n/")).sort();
  expect(catalogs.length).toBeGreaterThan(0);
  // Only English exists as active and fallback locale. No Gujarati or Hindi catalog is requested.
  for (const catalog of catalogs) expect(catalog).toMatch(/\/en\.json$/);
  expect(new Set(catalogs).size).toBe(catalogs.length);

  const fonts = urls.filter((u) => u.endsWith(".woff2"));
  expect(fonts.some((u) => u.includes("noto-sans-latin"))).toBe(true);
  // The language selector shows the native names of gu and hi, so the browser fetches the regular
  // weight of those two scripts through unicode-range. Nothing else of them is needed: no bold.
  expect(fonts.filter((u) => /-700-/.test(u) && !/latin/.test(u))).toEqual([]);
  expect(fonts.length).toBeLessThanOrEqual(5);

  // Lazy route chunks (forbidden, login) belong to other URLs and are not downloaded here.
  // Every script fetched must be entry code that index.html references (main + modulepreload).
  // A fixed count breaks whenever the bundler splits shared code differently, so compare by name.
  // Service worker scripts are registered by the PWA and are not route code.
  const html = await (await page.request.get("/index.html")).text();
  const entry = new Set(
    [...html.matchAll(/(?:src|href)="\/?([\w.-]+\.js)"/g)].map(
      (m) => `/${m[1]}`,
    ),
  );
  const scripts = urls.filter(
    (u) =>
      u.endsWith(".js") &&
      !/\/(ngsw-worker|safety-worker|worker-basic)(\.min)?\.js$/.test(u),
  );
  expect(scripts.length).toBeGreaterThan(0);
  expect(scripts.filter((u) => !entry.has(u))).toEqual([]);
});
