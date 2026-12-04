// Validates: Requirements 10.8
// axe-core (WCAG 2.2 AA tags) on each covered route state of the production build. Serious and
// critical violations fail the test.
import { expect, test, type Page } from "@playwright/test";
// eslint-disable-next-line @nx/enforce-module-boundaries -- Playwright loads the Test_Kit source directly by path
import {
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
} from "../../../../libs/frontend/shared/testing/src/mock-gateway.ts";
import { expectNoSeriousViolations } from "./support/axe.ts";
import { installMockGateway } from "./support/mock-gateway-routes.ts";

test.use({ serviceWorkers: "block" });

const VALID_CONFIG = {
  apiBaseUrl: "http://localhost:3000",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en", "gu", "hi"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
};

async function install(
  context: Parameters<typeof installMockGateway>[0],
): Promise<void> {
  let hasCookie = false;
  const { onRequest, onResponse } = await installMockGateway(context);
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
    return {
      ...response,
      body: {
        ...(response.body as object),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    };
  });
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill(MOCK_VALID_EMAIL);
  await page.getByLabel(/password/i).fill(MOCK_VALID_PASSWORD);
  await page.locator("form button[type=submit]").click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

test.describe("accessibility (axe-core, WCAG 2.2 AA)", () => {
  test("login", async ({ page, context }) => {
    await install(context);
    await page.goto("/login");
    await expect(page.getByLabel(/email/i)).toBeVisible();
    await expectNoSeriousViolations(page);
  });

  test("login with an error alert", async ({ page, context }) => {
    await install(context);
    await page.goto("/login");
    await page.getByLabel(/email/i).fill(MOCK_VALID_EMAIL);
    await page.getByLabel(/password/i).fill("wrong-password-value");
    await page.locator("form button[type=submit]").click();
    await expect(page.getByRole("alert").first()).toBeVisible();
    await expectNoSeriousViolations(page);
  });

  test("login with empty-field validation errors", async ({
    page,
    context,
  }) => {
    await install(context);
    await page.goto("/login");
    await page.locator("form button[type=submit]").click();
    await expect(page.getByRole("alert").first()).toBeVisible();
    await expectNoSeriousViolations(page);
  });

  test("home (signed in)", async ({ page, context }) => {
    await install(context);
    await signIn(page);
    await expect(page.locator("main")).toBeVisible();
    await expectNoSeriousViolations(page);
  });

  test("not-found (signed out)", async ({ page, context }) => {
    await install(context);
    await page.goto("/no-such-page");
    await expect(page.locator("main h1")).toBeVisible();
    await expectNoSeriousViolations(page);
  });

  test("forbidden", async ({ page, context }) => {
    await install(context);
    await signIn(page);
    await page.goto("/forbidden");
    await expect(
      page.getByRole("heading", { name: "You do not have access", level: 2 }),
    ).toBeVisible();
    await expectNoSeriousViolations(page);
  });

  test("offline banner state", async ({ page, context }) => {
    await install(context);
    await signIn(page);
    await context.setOffline(true);
    await expect(
      page.getByRole("status").filter({ hasText: "You are offline" }),
    ).toBeVisible();
    await expectNoSeriousViolations(page);
  });

  test("home at a narrow mobile viewport", async ({ page, context }) => {
    await install(context);
    await page.setViewportSize({ width: 320, height: 640 });
    await signIn(page);
    await expectNoSeriousViolations(page);
  });

  for (const locale of ["gu", "hi"] as const) {
    test(`login in locale ${locale}`, async ({ page, context }) => {
      await install(context);
      await page.route("**/config.json", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ...VALID_CONFIG, defaultLocale: locale }),
        }),
      );
      await page.goto("/login");
      await expect(page.locator("form button[type=submit]")).toBeVisible();
      await expectNoSeriousViolations(page);
    });
  }

  test("configuration-error page", async ({ page }) => {
    await page.route("**/config.json", (route) =>
      route.fulfill({ status: 404, body: "" }),
    );
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "PantryLoop cannot start",
      { timeout: 20_000 },
    );
    await expectNoSeriousViolations(page);
  });
});
