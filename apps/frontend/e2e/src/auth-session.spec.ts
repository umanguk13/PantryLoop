// Validates: Requirements 15.1, 16.6, 16.7, 16.9, 17.2, 17.3, 17.5, 22 (offline banner)
// Sign-in, session restore on reload, token expiry with refresh, refresh failure, sign-out, forbidden,
// suspended organization and offline states against the production build. The gateway is the
// Test_Kit mock gateway installed through `installMockGateway`. The configuration-error page is
// covered by `config-error.spec.ts` (task 28.6), which this suite does not repeat.
import { expect, test, type Page } from "@playwright/test";
// eslint-disable-next-line @nx/enforce-module-boundaries -- Playwright loads the Test_Kit source directly by path
import {
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
} from "../../../../libs/frontend/shared/testing/src/mock-gateway.ts";
import { installMockGateway } from "./support/mock-gateway-routes.ts";

// The service worker is covered by no-api-cache.spec.ts. Blocking it keeps these flows deterministic.
test.use({ serviceWorkers: "block" });

const HOUR_MS = 3_600_000;

interface Harness {
  readonly paths: () => string[];
  readonly count: (path: string) => number;
  /** Access-token lifetime for the next session and refresh responses. */
  setLifetimeMs(ms: number): void;
  /** Make every refresh answer 401 UNAUTHENTICATED from now on. */
  rejectRefresh(): void;
}

/**
 * Starts signed out: the mock accepts every cookie refresh, so refresh is rejected until a
 * successful sign-in, and again after logout, as the real gateway does once the cookie is gone.
 */
async function install(
  context: Parameters<typeof installMockGateway>[0],
): Promise<Harness> {
  let hasCookie = false;
  let lifetimeMs = HOUR_MS;
  const { gateway, onRequest, onResponse } = await installMockGateway(context);
  onRequest((path, gw) => {
    if (path === "/api/v1/auth/refresh" && !hasCookie)
      gw.failNext("UNAUTHENTICATED");
  });
  onResponse((path, response) => {
    if (path === "/api/v1/auth/logout") hasCookie = false;
    if (response.status !== 200) return undefined;
    if (path === "/api/v1/auth/session") hasCookie = true;
    if (path !== "/api/v1/auth/session" && path !== "/api/v1/auth/refresh")
      return undefined;
    // The fixture expiry is in the past. Use a real lifetime so the refresh timer is meaningful.
    return {
      ...response,
      body: {
        ...(response.body as object),
        expiresAt: new Date(Date.now() + lifetimeMs).toISOString(),
      },
    };
  });
  return {
    paths: () => gateway.requests.map((r) => r.path),
    count: (path) => gateway.requests.filter((r) => r.path === path).length,
    setLifetimeMs: (ms) => void (lifetimeMs = ms),
    rejectRefresh: () => {
      onRequest((path, gw) => {
        if (path === "/api/v1/auth/refresh") gw.failNext("UNAUTHENTICATED");
      });
    },
  };
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill(MOCK_VALID_EMAIL);
  await page.getByLabel(/password/i).fill(MOCK_VALID_PASSWORD);
  await page.locator("form button[type=submit]").click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(signOutButton(page)).toBeVisible();
}

const signOutButton = (page: Page) =>
  page.getByRole("button", { name: "Sign out" });

test.describe("sign-in", () => {
  // @smoke tests also run on Firefox and WebKit (playwright.config.ts, task 44.3).
  test("a visitor without a session is sent to the sign-in form @smoke", async ({
    page,
    context,
  }) => {
    await install(context);
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByLabel(/email/i)).toBeVisible();
    await expect(signOutButton(page)).toHaveCount(0);
  });

  test("valid credentials open the authenticated area and load /me @smoke", async ({
    page,
    context,
  }) => {
    const gw = await install(context);
    await signIn(page);
    expect(gw.paths()).toEqual(
      expect.arrayContaining(["/api/v1/auth/session", "/api/v1/me"]),
    );
    // Nothing from the session reaches the URL.
    expect(page.url()).not.toContain("token");
  });

  test("wrong credentials show an error and keep the form", async ({
    page,
    context,
  }) => {
    await install(context);
    await page.goto("/login");
    await page.getByLabel(/email/i).fill(MOCK_VALID_EMAIL);
    await page.getByLabel(/password/i).fill("wrong-password-value");
    await page.locator("form button[type=submit]").click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("alert").first()).toBeVisible();
    await expect(signOutButton(page)).toHaveCount(0);
  });
});

test.describe("session restore", () => {
  test("a reload re-authenticates through refresh and /me without showing the form", async ({
    page,
    context,
  }) => {
    const gw = await install(context);
    await signIn(page);
    const refreshesBefore = gw.count("/api/v1/auth/refresh");
    const meBefore = gw.count("/api/v1/me");
    await page.reload();
    await expect(signOutButton(page)).toBeVisible();
    await expect(page).not.toHaveURL(/\/login/);
    expect(gw.count("/api/v1/auth/refresh")).toBeGreaterThan(refreshesBefore);
    expect(gw.count("/api/v1/me")).toBeGreaterThan(meBefore);
  });
});

test.describe("token expiry and refresh", () => {
  test("the app refreshes before the access token expires and stays signed in", async ({
    page,
    context,
  }) => {
    const gw = await install(context);
    // Margin is 60 s, so a 63 s token is refreshed after about 3 s.
    gw.setLifetimeMs(63_000);
    await signIn(page);
    gw.setLifetimeMs(HOUR_MS);
    const before = gw.count("/api/v1/auth/refresh");
    await expect
      .poll(() => gw.count("/api/v1/auth/refresh"), { timeout: 15_000 })
      .toBeGreaterThan(before);
    await expect(signOutButton(page)).toBeVisible();
    await expect(page).not.toHaveURL(/\/login/);
  });
});

test.describe("refresh failure", () => {
  test("a rejected refresh ends the session and guarded routes return to sign-in", async ({
    page,
    context,
  }) => {
    const gw = await install(context);
    gw.setLifetimeMs(63_000);
    await signIn(page);
    gw.rejectRefresh();
    await expect(signOutButton(page)).toHaveCount(0, { timeout: 15_000 });
    // The session is gone, so the next navigation to a guarded route lands on sign-in.
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
  });
});

test.describe("sign-out", () => {
  test("sign-out calls logout, returns to sign-in and a reload stays signed out", async ({
    page,
    context,
  }) => {
    const gw = await install(context);
    await signIn(page);
    await signOutButton(page).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(gw.paths()).toContain("/api/v1/auth/logout");
    await expect(signOutButton(page)).toHaveCount(0);
    await page.reload();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
  });
});

test.describe("forbidden state", () => {
  test("the forbidden route shows the neutral access-denied state", async ({
    page,
    context,
  }) => {
    await install(context);
    await signIn(page);
    await page.goto("/forbidden");
    await expect(
      page.getByRole("heading", { name: "You do not have access", level: 2 }),
    ).toBeVisible();
    // The text says nothing about whether a resource exists.
    await expect(page.locator("main")).not.toContainText(/not found/i);
    await expect(page).toHaveURL(/\/forbidden$/);
  });

  test("a signed-out visitor is sent to sign-in, not shown the forbidden state", async ({
    page,
    context,
  }) => {
    await install(context);
    await page.goto("/forbidden");
    await expect(page).toHaveURL(/\/login$/);
  });
});

test.describe("suspended organization state", () => {
  // APP GAP (reported with task 42.2): `core/auth` records ORGANIZATION_SUSPENDED in the
  // OutcomeHandler (`organizationSuspended`, `writesBlocked`), but nothing in apps/frontend/web or
  // core/layout renders it, and the PL-001 app has no feature route that sends a write. The
  // suspended-organization UI therefore cannot be reached or asserted in the production bundle.
  // Unskip when a screen renders `OutcomeHandler.organizationSuspended`.
  test.fixme("a suspended organization sees the suspended state and writes are blocked", async () => {
    // Mock side is ready: `gateway.failNext("ORGANIZATION_SUSPENDED")` on the first write.
  });
});

test.describe("offline state", () => {
  test("going offline shows the offline banner and coming back removes it", async ({
    page,
    context,
  }) => {
    await install(context);
    await signIn(page);
    const banner = page.getByText(/You are offline/);
    await expect(banner).toHaveCount(0);
    await context.setOffline(true);
    await expect(banner).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "You are offline" }),
    ).toBeVisible();
    await context.setOffline(false);
    await expect(banner).toHaveCount(0);
  });
});

test.describe("configuration error", () => {
  test("is covered by config-error.spec.ts: missing, invalid, unreachable and timeout cases", async ({
    page,
  }) => {
    await page.route("**/config.json", (route) =>
      route.fulfill({ status: 404, body: "" }),
    );
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "PantryLoop cannot start",
      { timeout: 20_000 },
    );
  });
});
