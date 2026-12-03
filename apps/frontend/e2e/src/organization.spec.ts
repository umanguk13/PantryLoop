// Synthetic browser integration fixtures, not a live-service acceptance test.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { PlatformRole } from "@pantryloop/frontend/shared/models";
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
const ID = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const INVITATION = "44444444-4444-4444-8444-444444444444";

async function install(
  context: BrowserContext,
  role: PlatformRole = "DONOR_ADMIN",
  newcomer = true,
  verified = false,
) {
  const organizationType = role.startsWith("NGO_")
    ? "NGO"
    : role.startsWith("DELIVERY_")
      ? "DELIVERY_PARTNER"
      : "DONOR";
  let signedIn = false;
  let created = !newcomer;
  let active: string | null = newcomer || role === "PLATFORM_ADMIN" ? null : ID;
  let conflict = false;
  let profile = {
    id: ID,
    organizationType,
    status: verified ? "VERIFIED" : "PENDING",
    aggregateVersion: 1,
    callerRole: role,
    legalName: "Synthetic Private Legal Name",
    displayName: "Synthetic Charity",
    publicLabel: null as string | null,
    description: null as string | null,
  };
  const writes: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body: unknown;
  }[] = [];
  const me = () => ({
    userId: USER,
    platformRoles: role === "PLATFORM_ADMIN" ? ["PLATFORM_ADMIN"] : [],
    provider: "synthetic",
    activeOrganizationId: active,
    memberships:
      created && role !== "PLATFORM_ADMIN"
        ? [
            {
              organizationId: ID,
              organizationType,
              organizationStatus: verified ? "VERIFIED" : "PENDING",
              role,
            },
          ]
        : [],
  });
  const gw = await installMockGateway(context);
  gw.onRequest((path, gateway) => {
    if (path === "/api/v1/auth/refresh" && !signedIn)
      gateway.failNext("UNAUTHENTICATED");
  });
  gw.onResponse((path, response) => {
    if (path === "/api/v1/me") return { ...response, status: 200, body: me() };
    if (path === "/api/v1/auth/logout") signedIn = false;
    if (path === "/api/v1/auth/session" && response.status === 200)
      signedIn = true;
    if (
      response.status === 200 &&
      (path === "/api/v1/auth/session" || path === "/api/v1/auth/refresh")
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
  await context.route(
    `${E2E_ORIGIN}/api/v1/me/active-organization`,
    async (route) => {
      active = ID;
      await route.fulfill({ json: me() });
    },
  );
  await context.route(`${E2E_ORIGIN}/api/v1/organizations**`, async (route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    const input: unknown =
      request.postData() === null ? undefined : request.postDataJSON();
    if (method !== "GET")
      writes.push({ method, path, headers: request.headers(), body: input });
    if (path.endsWith("/profile") && method === "PATCH") {
      if (conflict) {
        await route.fulfill({
          status: 409,
          headers: { "x-correlation-id": "synthetic-conflict-reference" },
          json: {
            error: { code: "VERSION_CONFLICT", message: "Synthetic conflict" },
          },
        });
        return;
      }
      const update = input as {
        legalName: string;
        displayName: string;
        publicLabel: string | null;
        description: string | null;
      };
      profile = {
        ...profile,
        ...update,
        aggregateVersion: profile.aggregateVersion + 1,
      };
      await route.fulfill({ json: profile });
    } else if (path === "/api/v1/organizations/invitations/accept") {
      if ((input as { code: string }).code === "synthetic-invalid-code") {
        await route.fulfill({
          status: 400,
          json: {
            error: {
              code: "INVITATION_INVALID",
              message: "Synthetic invalid invitation",
            },
          },
        });
        return;
      }
      created = true;
      await route.fulfill({
        json: { organizationId: ID, membershipId: MEMBER, role },
      });
    } else if (path === "/api/v1/organizations") {
      if (method === "POST") {
        created = true;
        const registration = input as {
          legalName: string;
          displayName: string;
        };
        profile = { ...profile, ...registration };
        await route.fulfill({
          status: 201,
          json: { ...profile, status: "PENDING" },
        });
      } else
        await route.fulfill({
          json: {
            items: created
              ? [
                  {
                    id: ID,
                    organizationType,
                    status: profile.status,
                    role,
                    displayName: profile.displayName,
                  },
                ]
              : [],
          },
        });
    } else if (path.endsWith(`/members/${MEMBER}`) && method === "PATCH") {
      await route.fulfill({
        status: 409,
        json: {
          error: {
            code: "LAST_ADMIN_PROTECTED",
            message: "Synthetic last administrator",
          },
        },
      });
    } else if (path.endsWith("/members"))
      await route.fulfill({
        json: {
          members: [
            {
              membershipId: MEMBER,
              userId: USER,
              role,
              status: "ACTIVE",
              joinedAt: "2030-01-01T00:00:00Z",
            },
          ],
        },
      });
    else if (path.endsWith("/invitations")) {
      const invitation = {
        invitationId: INVITATION,
        role: "DONOR_STAFF",
        status: "PENDING",
        expiresAt: "2030-01-02T00:00:00Z",
        createdAt: "2030-01-01T00:00:00Z",
        createdByUserId: USER,
      };
      await route.fulfill({
        status: method === "POST" ? 201 : 200,
        json:
          method === "POST"
            ? { ...invitation, code: "synthetic-once-only-code" }
            : { invitations: [] },
      });
    } else await route.fulfill({ json: profile });
  });
  return {
    writes,
    setConflict: () => {
      conflict = true;
    },
  };
}
async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill(MOCK_VALID_EMAIL);
  await page.getByLabel(/password/i).fill(MOCK_VALID_PASSWORD);
  await page.locator("form button[type=submit]").click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

test("zero organizations is a clean empty state; invitation validation is translated and codes are cleared", async ({
  context,
  page,
}) => {
  const fixture = await install(context);
  await signIn(page);
  await page.goto("/organizations");
  await expect(
    page.getByText("You have no organizations.", { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  const code = page.getByLabel("Invitation code");
  await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  await expect(
    page.getByText("Enter an invitation code.", { exact: true }),
  ).toBeVisible();
  await code.fill("   ");
  await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  await expect(
    page.getByText("Enter an invitation code.", { exact: true }),
  ).toBeVisible();
  expect(fixture.writes).toHaveLength(0);
  await code.fill("synthetic-invalid-code");
  await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  await expect(
    page.getByText("INVITATION_INVALID", { exact: true }),
  ).toBeVisible();
  await expect(code).toHaveValue("");
  await expect(page.getByText(/Invalid input: expected/)).toHaveCount(0);
  await code.fill("  synthetic-valid-code  ");
  await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  await expect(code).toHaveValue("");
  await expect(
    page.getByRole("heading", { name: "Synthetic Charity" }),
  ).toBeVisible();
  expect(fixture.writes.at(-1)?.body).toEqual({ code: "synthetic-valid-code" });
  await expectNoSeriousViolations(page);
});

for (const failure of [403, 404, 500, "network"] as const) {
  test(`organization list ${failure} is a translated error, never an empty organization result`, async ({
    context,
    page,
  }) => {
    await install(context);
    await context.route(`${E2E_ORIGIN}/api/v1/organizations`, async (route) => {
      if (failure === "network") await route.abort("connectionfailed");
      else
        await route.fulfill({
          status: failure,
          headers: { "x-correlation-id": "synthetic-runtime-reference" },
          json: {
            error: {
              code:
                failure === 404
                  ? "NOT_FOUND"
                  : failure === 403
                    ? "FORBIDDEN"
                    : "INTERNAL_ERROR",
              message: "Synthetic API failure",
            },
          },
        });
    });
    await signIn(page);
    await page.goto("/organizations");
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("You have no organizations.", { exact: false }),
    ).toHaveCount(0);
    await expect(page.getByText(/ui\.errors\.|ui\.state\./)).toHaveCount(0);
    if (failure !== "network")
      await expect(
        page.getByText("Support reference:", { exact: false }),
      ).toBeVisible();
    await expectNoSeriousViolations(page);
  });
}

for (const role of [
  "PLATFORM_ADMIN",
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
] as const) {
  test(`implemented navigation respects ${role} including membership-free platform administration`, async ({
    context,
    page,
  }) => {
    await install(context, role, false, true);
    await signIn(page);
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    await expect(
      nav.getByRole("link", { name: "Organizations", exact: true }),
    ).toBeVisible();
    const donations = nav.getByRole("link", { name: "Donations", exact: true });
    if (role === "PLATFORM_ADMIN")
      await expect(
        page.getByRole("heading", { name: "Administration home" }),
      ).toBeVisible();
    if (role.startsWith("DONOR_")) await expect(donations).toBeVisible();
    else {
      await expect(donations).toHaveCount(0);
      await page.goto("/donations");
      await expect(
        page.getByRole("heading", { name: "Page not found", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Donor dashboard" }),
      ).toHaveCount(0);
    }
  });
}

test("a missing active profile does not erase the successfully loaded organizations", async ({
  context,
  page,
}) => {
  await install(context, "DONOR_ADMIN", false);
  await context.route(`${E2E_ORIGIN}/api/v1/organizations/${ID}`, (route) =>
    route.fulfill({
      status: 404,
      json: {
        error: { code: "NOT_FOUND", message: "Synthetic missing profile" },
      },
    }),
  );
  await signIn(page);
  await page.goto("/organizations");
  await expect(
    page.getByText("We could not find what you were looking for.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Synthetic Charity" }),
  ).toBeVisible();
  await expect(
    page.getByText("You have no organizations.", { exact: false }),
  ).toHaveCount(0);
});

for (const width of [1280, 320]) {
  test(`organization registration, profile and invitations at ${width}px`, async ({
    page,
    context,
  }) => {
    const h = await install(context);
    await page.setViewportSize({ width, height: 800 });
    await signIn(page);
    await page.goto("/organizations/register");
    await page
      .getByLabel("Legal name", { exact: true })
      .fill("Synthetic New Donor");
    await page
      .getByLabel("Display name", { exact: true })
      .fill("Synthetic Public Donor");
    const save = page.getByRole("button", { name: "Save", exact: true });
    await save.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect(page).toHaveURL(/\/organizations$/);
    expect(
      h.writes.filter(
        (w) => w.method === "POST" && w.path.endsWith("/organizations"),
      ),
    ).toHaveLength(1);
    expect(h.writes[0]?.headers["idempotency-key"]).toBeTruthy();
    await page.getByRole("button", { name: "Use this organization" }).click();
    await page
      .getByRole("link", { name: "Organization profile", exact: true })
      .first()
      .click();
    await page
      .getByLabel("Display name", { exact: true })
      .fill("Synthetic Edited Donor");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Synthetic Edited Donor" }),
    ).toBeVisible();
    const patch = h.writes.find((w) => w.method === "PATCH");
    expect(patch?.body).toMatchObject({
      expectedVersion: 1,
      displayName: "Synthetic Edited Donor",
    });
    expect(patch?.headers["x-active-organization-id"]).toBe(ID);
    await expectNoSeriousViolations(page);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.getByRole("link", { name: "Invitations", exact: true }).click();
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect(page.locator("output")).toHaveText("synthetic-once-only-code");
    await page.getByRole("link", { name: "Members", exact: true }).click();
    await page.getByRole("link", { name: "Invitations", exact: true }).click();
    await expect(page.locator("output")).toHaveCount(0);
    await expectNoSeriousViolations(page);
  });
}

test("NGO administrator creates, edits and removes a service area with explicit confirmation", async ({
  context,
  page,
}) => {
  await install(context, "NGO_ADMIN", false, true);
  let area: {
    id: string;
    kind: "RADIUS";
    center: { lat: number; lng: number };
    radiusMeters: number;
    createdAt: string;
  } | null = null;
  const methods: string[] = [];
  await context.route(
    `${E2E_ORIGIN}/api/v1/organizations/${ID}/service-areas**`,
    async (route) => {
      const request = route.request(),
        method = request.method();
      if (method === "GET") {
        await route.fulfill({ json: { items: area === null ? [] : [area] } });
        return;
      }
      methods.push(method);
      if (method === "DELETE") area = null;
      else {
        const body = request.postDataJSON() as {
          center: { lat: number; lng: number };
          radiusMeters: number;
        };
        area = {
          id: INVITATION,
          kind: "RADIUS",
          ...body,
          createdAt: "2030-01-01T00:00:00Z",
        };
      }
      await route.fulfill({
        status: method === "POST" ? 201 : 200,
        json: {
          aggregateVersion: methods.length + 1,
          activeServiceAreaIds: area === null ? [] : [area.id],
        },
      });
    },
  );
  await signIn(page);
  await page.goto("/organizations/service-areas");
  await expect(
    page.getByText("No service areas have been configured.", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Save service area", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Enter valid coordinates",
  );
  expect(methods).toEqual([]);
  await page.getByLabel("Center latitude", { exact: true }).fill("23");
  await page.getByLabel("Center longitude", { exact: true }).fill("72");
  await page.getByLabel("Radius in meters", { exact: true }).fill("500");
  await page
    .getByRole("button", { name: "Save service area", exact: true })
    .click();
  await expect(page.getByText(/500 meters/)).toBeVisible();
  await page
    .getByRole("button", { name: "Edit service area", exact: true })
    .click();
  await page.getByLabel("Radius in meters", { exact: true }).fill("800");
  await page
    .getByRole("button", { name: "Save service area", exact: true })
    .click();
  await expect(page.getByText(/800 meters/)).toBeVisible();
  await page
    .getByRole("button", { name: "Remove service area", exact: true })
    .click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(
    page.getByText("No service areas have been configured.", { exact: true }),
  ).toBeVisible();
  expect(methods).toEqual(["POST", "PUT", "DELETE"]);
  await expectNoSeriousViolations(page);
});
test("staff gets a read-only profile and no invitation navigation or role mutation actions", async ({
  page,
  context,
}) => {
  const h = await install(context, "DONOR_STAFF", false);
  await signIn(page);
  await page.goto("/organizations/profile");
  await expect(
    page.getByText("Only organization administrators can edit.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByLabel("Legal name", { exact: true })).toHaveCount(0);
  await expect(
    page.getByText("Synthetic Private Legal Name", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Invitations", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Members", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Change role", exact: true }),
  ).toHaveCount(0);
  expect(h.writes).toEqual([]);
});
test("role management surfaces last-admin protection without offering incompatible roles", async ({
  page,
  context,
}) => {
  await install(context, "DONOR_ADMIN", false);
  await signIn(page);
  await page.goto("/organizations/members");
  const role = page.getByLabel("Organization role", { exact: true });
  await expect(role.locator("option")).toHaveCount(2);
  await role.selectOption("DONOR_STAFF");
  await page.getByRole("button", { name: "Change role", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("LAST_ADMIN_PROTECTED");
  await expect(page.getByText("Your changes were saved.")).toHaveCount(0);
});

test("an account without memberships accepts an invitation and refreshes its organization choices", async ({
  page,
  context,
}) => {
  const h = await install(context, "DONOR_STAFF", true);
  await signIn(page);
  await page.goto("/organizations");
  await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  await expect(
    page.getByLabel("Invitation code", { exact: true }),
  ).toBeFocused();
  await page
    .getByLabel("Invitation code", { exact: true })
    .fill("synthetic-invitation-code");
  await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Use this organization" }),
  ).toBeVisible();
  await expect(page.getByLabel("Invitation code", { exact: true })).toHaveValue(
    "",
  );
  expect(
    h.writes.filter((write) => write.path.endsWith("/invitations/accept")),
  ).toHaveLength(1);
});

test("a backend version conflict shows its support reference rather than a false save", async ({
  page,
  context,
}) => {
  const h = await install(context, "DONOR_ADMIN", false);
  await signIn(page);
  await page.goto("/organizations/profile");
  await page
    .getByLabel("Display name", { exact: true })
    .fill("Synthetic Conflict");
  h.setConflict();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("VERSION_CONFLICT");
  await expect(page.getByRole("alert")).toContainText(
    "synthetic-conflict-reference",
  );
  await expect(page.getByText("Your changes were saved.")).toHaveCount(0);
  await expectNoSeriousViolations(page);
});
