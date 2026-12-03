// Synthetic intercepted APIs only. These fixtures are never bundled in the application.
import { expect, test, type BrowserContext } from "@playwright/test";
// eslint-disable-next-line @nx/enforce-module-boundaries -- E2E uses the shared synthetic test identities
import {
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
} from "../../../../libs/frontend/shared/testing/src/mock-gateway.ts";
import {
  E2E_ORIGIN,
  installMockGateway,
} from "./support/mock-gateway-routes.ts";
import { expectNoSeriousViolations } from "./support/axe.ts";
const ID = "11111111-1111-4111-8111-111111111111";
test.use({ serviceWorkers: "block" });
async function install(context: BrowserContext) {
  let signedIn = false,
    created = false;
  let donation = {
    id: ID,
    version: 1,
    foodName: "",
    description: null as string | null,
    categoryCode: null as string | null,
    foodConditionCode: null,
    quantity: null as number | null,
    unitCode: null as string | null,
    allergenMode: null,
    allergenCodes: [],
    storageCodes: [],
    handlingCodes: [],
    preparedAt: null,
    useByAt: null,
    collectionWindowStartAt: null,
    collectionDeadlineAt: null,
    listingStatus: "DRAFT",
    availabilityStatus: "AVAILABLE",
    createdAt: "2030-01-01T00:00:00Z",
    updatedAt: "2030-01-01T00:00:00Z",
  };
  const writes: {
    path: string;
    method: string;
    body: Record<string, unknown> | null;
    key: string | undefined;
  }[] = [];
  const uploadedImages: { id: string; contentType: string; sizeBytes: number; position: number }[] = [];
  const gw = await installMockGateway(context);
  gw.onRequest((path, gateway) => {
    if (path === "/api/v1/auth/refresh" && !signedIn)
      gateway.failNext("UNAUTHENTICATED");
  });
  gw.onResponse((path, response) => {
    if (path === "/api/v1/me")
      return {
        ...response,
        status: 200,
        body: {
          userId: "22222222-2222-4222-8222-222222222222",
          platformRoles: [],
          provider: "synthetic",
          activeOrganizationId: ID,
          memberships: [
            {
              organizationId: ID,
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
    )
      return {
        ...response,
        body: {
          ...(response.body as object),
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      };
    return undefined;
  });
  await context.route(`${E2E_ORIGIN}/api/v1/donations**`, async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname,
      method = request.method();
    const body =
      request.postData() === null || request.headers()["content-type"]?.startsWith("multipart/form-data")
        ? null
        : (request.postDataJSON() as Record<string, unknown>);
    if (method !== "GET")
      writes.push({
        path,
        method,
        body,
        key: request.headers()["idempotency-key"],
      });
    if (path.endsWith("/reference-data")) {
      await route.fulfill({
        json: {
          catalogs: Object.fromEntries(
            [
              ["categories", ["MEAL"]],
              ["units", ["KG"]],
              ["foodConditions", ["PREPARED"]],
              ["allergens", ["MILK"]],
              ["storageCodes", ["CHILLED"]],
              ["handlingCodes", ["SEALED"]],
            ].map(([key, values]) => [
              key,
              { configured: true, version: "synthetic-catalog", values },
            ]),
          ),
        },
      });
    } else if (path.endsWith("/history"))
      await route.fulfill({ json: { items: [], nextCursor: null } });
    else if (path.endsWith("/images")) {
      if (method === "POST") {
        donation = { ...donation, version: donation.version + 1 };
        const image = { id: "33333333-3333-4333-8333-333333333333", contentType: "image/png", sizeBytes: 68, position: 0 };
        uploadedImages.push(image);
        await route.fulfill({ status: 201, json: { ...image, donationId: ID, version: donation.version } });
      } else await route.fulfill({ json: { donationId: ID, images: uploadedImages } });
    }
    else if (path.endsWith("/pickup-location")) {
      donation = { ...donation, version: donation.version + 1 };
      await route.fulfill({
        json: {
          donationId: ID,
          version: donation.version,
          publicLocation: { localityLabel: "Synthetic district" },
        },
      });
    } else if (path.endsWith("/publish")) {
      expect(body?.["expectedVersion"]).toBe(donation.version);
      donation = {
        ...donation,
        listingStatus: "PUBLISHED",
        version: donation.version + 1,
      };
      await route.fulfill({ json: donation });
    } else if (method === "POST" || method === "PATCH") {
      created = true;
      donation = {
        ...donation,
        ...body,
        version: method === "POST" ? 1 : donation.version + 1,
      };
      await route.fulfill({
        status: method === "POST" ? 201 : 200,
        json: donation,
      });
    } else if (path === "/api/v1/donations")
      await route.fulfill({
        json: { items: created ? [donation] : [], nextCursor: null },
      });
    else await route.fulfill({ json: donation });
  });
  return writes;
}
for (const width of [1280, 320]) {
  test(`donor creates, edits, sets private pickup and publishes at ${width}px`, async ({
    page,
    context,
  }, testInfo) => {
    const writes = await install(context);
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
    await page.goto("/donations");
    await expect(
      page.getByRole("heading", { name: "Donor dashboard" }),
    ).toBeVisible();
    await expect(
      page.getByText("No donations match this filter.", { exact: false }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Save donation", exact: true })
      .click();
    await expect(
      page.getByText("Enter a food name.", { exact: true }),
    ).toBeVisible();
    expect(writes).toHaveLength(0);
    await page
      .getByLabel("Food name", { exact: true })
      .fill("Synthetic community meal");
    await page
      .getByRole("button", { name: "Save donation", exact: true })
      .evaluate((button) => {
        (button as HTMLButtonElement).click();
        (button as HTMLButtonElement).click();
      });
    await expect(
      page.getByRole("heading", { name: "Edit donation", exact: true }),
    ).toBeVisible();
    expect(
      writes.filter(
        (w) => w.method === "POST" && w.path.endsWith("/donations"),
      ),
    ).toHaveLength(1);
    await page.getByLabel("Quantity", { exact: true }).fill("10");
    await page.getByLabel("Unit", { exact: true }).fill("KG");
    await page.getByLabel("Category", { exact: true }).fill("MEAL");
    await page
      .getByRole("button", { name: "Save donation", exact: true })
      .click();
    await expect(
      page.getByText("Your changes were saved.", { exact: true }),
    ).toBeVisible();
    await page.getByLabel("Select an image", { exact: true }).setInputFiles({
      name: "synthetic.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcxkAAAAASUVORK5CYII=", "base64"),
    });
    await expect(page.getByRole("img", { name: "Selected donation image preview" })).toBeVisible();
    await page.getByRole("button", { name: "Upload image", exact: true }).click();
    await expect(page.getByText("image/png - 68 bytes", { exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: "Selected donation image preview" })).toHaveCount(0);
    await page
      .getByLabel("Private pickup address", { exact: true })
      .fill("Synthetic private donor address");
    await page.getByLabel("Private latitude", { exact: true }).fill("23.02");
    await page.getByLabel("Private longitude", { exact: true }).fill("72.57");
    await page
      .getByLabel("Public locality", { exact: true })
      .fill("Synthetic district");
    await page
      .getByRole("button", { name: "Save pickup location", exact: true })
      .click();
    await expect(
      page.getByLabel("Private pickup address", { exact: true }),
    ).toHaveValue("");
    await page
      .getByLabel("Declaration policy version", { exact: false })
      .fill("synthetic-policy-v1");
    await page
      .getByLabel("I confirm the donation details", { exact: false })
      .check();
    await page
      .getByRole("button", { name: "Publish donation", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Pause donation", exact: true }),
    ).toBeVisible();
    const publish = writes.find((w) => w.path.endsWith("/publish"));
    expect(publish?.body).toMatchObject({
      expectedVersion: 4,
      declarationPolicyVersion: "synthetic-policy-v1",
    });
    expect(writes.every((w) => Boolean(w.key))).toBe(true);
    expect(
      writes.find((w) => w.path.endsWith("/pickup-location"))?.body,
    ).toMatchObject({ exactLat: 23.02, exactLng: 72.57 });
    await expect(
      page.getByText(/^(?:donation|ui)\.[A-Za-z][\w.]*$/),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expectNoSeriousViolations(page);
    await page.screenshot({ path: testInfo.outputPath(`donation-${width}-synthetic.png`), fullPage: true });
  });
}
