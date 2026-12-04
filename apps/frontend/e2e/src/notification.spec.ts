// Synthetic intercepted responses only; this does not prove live delivery or persistence.
import { expect, test, type BrowserContext } from "@playwright/test";
// eslint-disable-next-line @nx/enforce-module-boundaries -- E2E uses the shared synthetic test identities
import {
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
} from "../../../../libs/frontend/shared/testing/src/mock-gateway.ts";
import { expectNoSeriousViolations } from "./support/axe.ts";
import {
  E2E_ORIGIN,
  installMockGateway,
} from "./support/mock-gateway-routes.ts";

test.use({ serviceWorkers: "block" });
const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";

async function install(context: BrowserContext) {
  let signedIn = false;
  let readAt: string | null = null;
  const gateway = await installMockGateway(context);
  gateway.onRequest((path, mock) => {
    if (path === "/api/v1/auth/refresh" && !signedIn)
      mock.failNext("UNAUTHENTICATED");
  });
  gateway.onResponse((path, response) => {
    if (path === "/api/v1/me")
      return {
        ...response,
        status: 200,
        body: {
          userId: USER,
          platformRoles: [],
          provider: "synthetic",
          activeOrganizationId: ORG,
          memberships: [
            {
              organizationId: ORG,
              organizationType: "DONOR",
              organizationStatus: "VERIFIED",
              role: "DONOR_ADMIN",
            },
          ],
        },
      };
    if (path === "/api/v1/auth/session" && response.status === 200)
      signedIn = true;
    if (
      (path === "/api/v1/auth/session" || path === "/api/v1/auth/refresh") &&
      response.status === 200
    ) {
      return {
        ...response,
        body: {
          ...(response.body as object),
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      };
    }
    return undefined;
  });
  const notification = () => ({
    id: ID,
    notificationType: "RESERVATION_ACCEPTED",
    category: "RESERVATIONS",
    title: "Synthetic reservation update",
    body: "Synthetic notification for browser testing.",
    deepLink: "/reservations",
    readState: readAt === null ? "UNREAD" : "READ",
    readAt,
    createdAt: "2030-01-01T10:00:00.000Z",
  });
  await context.route(`${E2E_ORIGIN}/api/v1/notifications**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith("/unread-count")) {
      await route.fulfill({
        json: {
          total: readAt === null ? 1 : 0,
          byCategory: {
            RESERVATIONS: readAt === null ? 1 : 0,
            VERIFICATION: 0,
            FULFILLMENT: 0,
            SYSTEM: 0,
          },
        },
      });
    } else if (url.pathname.endsWith("/read-all")) {
      const updatedCount = readAt === null ? 1 : 0;
      readAt ??= "2030-01-01T11:00:00.000Z";
      await route.fulfill({ json: { updatedCount } });
    } else if (url.pathname.endsWith("/read")) {
      readAt ??= "2030-01-01T11:00:00.000Z";
      await route.fulfill({ json: notification() });
    } else if (url.pathname.endsWith(`/${ID}`)) {
      await route.fulfill({ json: notification() });
    } else {
      const filter = url.searchParams.get("readState");
      const matches = filter === null || filter === notification().readState;
      await route.fulfill({
        json: { items: matches ? [notification()] : [], nextCursor: null },
      });
    }
  });
  await context.route(`${E2E_ORIGIN}/api/v1/activity**`, async (route) => {
    await route.fulfill({
      json: { items: [notification()], nextCursor: null },
    });
  });
}

for (const width of [1280, 320]) {
  test(`synthetic notifications work and remain accessible at ${width}px`, async ({
    page,
    context,
  }) => {
    await install(context);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/login");
    await page.getByLabel("Email address").fill(MOCK_VALID_EMAIL);
    await page
      .getByLabel("Password", { exact: true })
      .fill(MOCK_VALID_PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Sign out", exact: true }),
    ).toBeVisible();
    await page.goto("/notifications");
    await expect(
      page.getByText("Synthetic reservation update").first(),
    ).toBeVisible();
    await expect(page.getByTestId("notification-badge")).toHaveText("1");
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    await expectNoSeriousViolations(page);
    await page.getByLabel("Read state").selectOption("UNREAD");
    await page
      .getByRole("button", {
        name: width === 320 ? "Mark all as read" : "Mark as read",
        exact: true,
      })
      .click();
    await expect(
      page.getByText("No notifications match these filters."),
    ).toBeVisible();
    await expect(page.getByTestId("notification-badge")).toHaveCount(0);
    await page.getByLabel("Read state").selectOption("");
    await page
      .getByRole("link", { name: "Synthetic reservation update" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Synthetic reservation update" }),
    ).toBeVisible();
    await page.reload();
    await expect(page.getByText("Read", { exact: true }).first()).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Mark as read", exact: true }),
    ).toHaveCount(0);
    await page.goto("/notifications/activity");
    await expect(
      page.getByRole("heading", { name: "Activity", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Synthetic reservation update").first(),
    ).toBeVisible();
  });
}
