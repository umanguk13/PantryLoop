// Validates: Requirements 23.4
// After an authenticated session on the production build (service worker active), no Cache Storage
// entry and no IndexedDB record contains an `/api/` request or response. The gateway is the Test_Kit
// mock gateway, reached through Playwright routes on the web origin. Extends task 28.6 / 42.
import { expect, test, type Page } from "@playwright/test";
// eslint-disable-next-line @nx/enforce-module-boundaries -- Playwright loads the Test_Kit source directly by path
import {
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
} from "../../../../libs/frontend/shared/testing/src/mock-gateway.ts";
import { installMockGateway } from "./support/mock-gateway-routes.ts";
// eslint-disable-next-line @nx/enforce-module-boundaries -- Playwright loads the Test_Kit source directly by path
import { SUCCESS_FIXTURES } from "../../../../libs/frontend/shared/testing/src/contract-fixtures.ts";

// Values that only an API response carries. They must not be stored anywhere.
const ME = SUCCESS_FIXTURES.meSingleMembership.response.body as {
  userId: string;
};

interface Inspection {
  readonly cacheNames: string[];
  readonly cacheEntries: { cache: string; url: string; responseUrl: string }[];
  readonly cacheBodyHits: string[];
  readonly idbDatabases: string[];
  readonly idbText: string;
}

async function inspectStorage(
  page: Page,
  markers: readonly string[],
): Promise<Inspection> {
  return page.evaluate(async (needles: readonly string[]) => {
    const cacheNames = await caches.keys();
    const cacheEntries: { cache: string; url: string; responseUrl: string }[] =
      [];
    const cacheBodyHits: string[] = [];
    for (const name of cacheNames) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const response = await cache.match(request);
        cacheEntries.push({
          cache: name,
          url: request.url,
          responseUrl: response?.url ?? "",
        });
        // Bundles legitimately contain the string "/api/", so bodies are searched for response
        // values only an API reply carries, and only when the body is text.
        const type = response?.headers.get("content-type") ?? "";
        if (response !== undefined && /json|text|javascript/.test(type)) {
          const text = await response.clone().text();
          for (const needle of needles) {
            if (text.includes(needle))
              cacheBodyHits.push(`${request.url}:${needle}`);
          }
        }
      }
    }

    /* eslint-disable no-restricted-globals -- test inspects real browser storage (IndexedDB) to prove nothing from /api/ is persisted */
    const idbDatabases: string[] = [];
    const chunks: string[] = [];
    const databases = (await indexedDB.databases?.()) ?? [];
    for (const info of databases) {
      if (info.name === undefined) continue;
      idbDatabases.push(info.name);
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(info.name as string);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      for (const storeName of Array.from(db.objectStoreNames)) {
        const store = db
          .transaction(storeName, "readonly")
          .objectStore(storeName);
        const records = await new Promise<unknown[]>((resolve, reject) => {
          const req = store.getAll();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
          const req = store.getAllKeys();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        chunks.push(`${info.name}/${storeName}`);
        chunks.push(JSON.stringify(keys));
        chunks.push(
          JSON.stringify(records, (_k, v: unknown) =>
            v instanceof ArrayBuffer ? "[binary]" : v,
          ),
        );
      }
      db.close();
      /* eslint-enable no-restricted-globals */
    }
    return {
      cacheNames,
      cacheEntries,
      cacheBodyHits,
      idbDatabases,
      idbText: chunks.join("\n"),
    };
  }, markers);
}

test("no Cache Storage entry or IndexedDB record holds an /api/ request or response after sign-in", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  let signedIn = false;
  const { gateway, onRequest, issuedTokens } =
    await installMockGateway(context);
  // The mock accepts every cookie-mode refresh. Reject it until the test signs in, so the app
  // starts unauthenticated and shows the login form.
  onRequest((path, gw) => {
    if (path === "/api/v1/auth/refresh" && !signedIn)
      gw.failNext("UNAUTHENTICATED");
    if (path === "/api/v1/auth/session") signedIn = true;
  });

  // 1. Load the production build and wait until the service worker is registered and active.
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // The first load is not controlled. Reload so the worker handles every request that follows.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect
    .poll(() =>
      page.evaluate(() => navigator.serviceWorker.controller !== null),
    )
    .toBe(true);

  // 2. Sign in through the form.
  await page.getByLabel(/email/i).fill(MOCK_VALID_EMAIL);
  await page.getByLabel(/password/i).fill(MOCK_VALID_PASSWORD);
  await page.locator("form button[type=submit]").click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect
    .poll(() => gateway.requests.map((r) => r.path))
    .toEqual(expect.arrayContaining(["/api/v1/auth/session", "/api/v1/me"]));

  // 3. Reload while authenticated: the session is restored through /auth/refresh and /me.
  await page.reload();
  await page.waitForLoadState("networkidle");
  expect(gateway.requests.map((r) => r.path)).toContain("/api/v1/auth/refresh");
  await expect(page).not.toHaveURL(/\/login/);

  // 4. Inspect storage.
  // Tokens are generated by the E2E gateway during this run.
  expect(issuedTokens.length).toBeGreaterThan(0);
  const API_MARKERS = [...issuedTokens, ME.userId];
  const found = await inspectStorage(page, API_MARKERS);

  // The worker is active and caches the shell, so the assertions below are not vacuous.
  expect(found.cacheNames.length).toBeGreaterThan(0);
  expect(found.cacheEntries.length).toBeGreaterThan(0);

  expect(
    found.cacheEntries.filter(
      (e) => e.url.includes("/api/") || e.responseUrl.includes("/api/"),
    ),
  ).toEqual([]);
  expect(found.cacheBodyHits).toEqual([]);
  expect(found.cacheNames.filter((n) => n.includes("/api/"))).toEqual([]);

  expect(found.idbText).not.toContain("/api/");
  for (const marker of API_MARKERS) {
    expect(found.idbText).not.toContain(marker);
  }
});
