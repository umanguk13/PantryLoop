// Multi-context donor/NGO session fixture (PL-001 task 42.4, Requirement 31.4). Two isolated
// Playwright browser contexts, one signed in as DONOR_ADMIN and one as NGO_ADMIN. Each context has
// its own mock gateway instance, its own identity, and access tokens generated inside the test.
// Later specs extend this into the full donor -> NGO workflow E2E.
import { randomBytes, randomUUID } from "node:crypto";
import {
  expect,
  test as base,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
// eslint-disable-next-line @nx/enforce-module-boundaries -- Playwright loads the Test_Kit source directly by path
import {
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
  type MockGateway,
} from "../../../../../libs/frontend/shared/testing/src/mock-gateway.ts";
import { installMockGateway } from "./mock-gateway-routes.ts";

export type E2eRole = "DONOR_ADMIN" | "NGO_ADMIN";

const ORGANIZATION_TYPE = { DONOR_ADMIN: "DONOR", NGO_ADMIN: "NGO" } as const;
const HOUR_MS = 3_600_000;

export interface RoleSession {
  readonly role: E2eRole;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly gateway: MockGateway;
  readonly userId: string;
  readonly organizationId: string;
  /** Every access token this session's gateway issued, in order. Generated in the test. */
  readonly issuedTokens: readonly string[];
  /** Every Bearer token the app presented to this session's gateway. */
  readonly presentedTokens: () => string[];
  signIn(): Promise<void>;
}

export interface MultiContext {
  readonly donor: RoleSession;
  readonly ngo: RoleSession;
}

const fakeToken = (prefix: string): string =>
  `${prefix}.${randomBytes(24).toString("hex")}`;

async function createRoleSession(
  browser: Browser,
  baseURL: string | undefined,
  role: E2eRole,
): Promise<RoleSession> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    serviceWorkers: "block",
  });
  const userId = randomUUID();
  const organizationId = randomUUID();
  const issuedTokens: string[] = [];
  let hasCookie = false;
  const { gateway, onRequest, onResponse } = await installMockGateway(context);

  // The mock accepts every cookie refresh. Reject it until this session signs in, so the app
  // starts signed out and shows the login form.
  onRequest((path, gw) => {
    if (path === "/api/v1/auth/refresh" && !hasCookie)
      gw.failNext("UNAUTHENTICATED");
  });
  onResponse((path, response) => {
    if (response.status !== 200) return undefined;
    if (path === "/api/v1/auth/logout") {
      hasCookie = false;
      return undefined;
    }
    if (path === "/api/v1/auth/session" || path === "/api/v1/auth/refresh") {
      if (path === "/api/v1/auth/session") hasCookie = true;
      const accessToken = fakeToken(`e2e-${role.toLowerCase()}`);
      issuedTokens.push(accessToken);
      return {
        ...response,
        body: {
          ...(response.body as object),
          accessToken,
          expiresAt: new Date(Date.now() + HOUR_MS).toISOString(),
        },
      };
    }
    if (path === "/api/v1/me") {
      return {
        ...response,
        body: {
          userId,
          provider: "supabase",
          memberships: [
            {
              organizationId,
              organizationType: ORGANIZATION_TYPE[role],
              role,
              organizationStatus: "VERIFIED",
            },
          ],
          activeOrganizationId: organizationId,
        },
      };
    }
    return undefined;
  });

  const page = await context.newPage();
  return {
    role,
    context,
    page,
    gateway,
    userId,
    organizationId,
    issuedTokens,
    presentedTokens: () =>
      gateway.requests.flatMap((r) => {
        const auth = Object.entries(r.headers ?? {}).find(
          ([k]) => k.toLowerCase() === "authorization",
        )?.[1];
        return auth === undefined ? [] : [auth.replace(/^Bearer\s+/i, "")];
      }),
    async signIn() {
      await page.goto("/login");
      await page.getByLabel(/email/i).fill(MOCK_VALID_EMAIL);
      await page.getByLabel(/password/i).fill(MOCK_VALID_PASSWORD);
      await page.locator("form button[type=submit]").click();
      await expect(page).not.toHaveURL(/\/login/);
      await expect(
        page.getByRole("button", { name: "Sign out" }),
      ).toBeVisible();
    },
  };
}

/** `multi` provides two signed-out sessions. Call `multi.donor.signIn()` / `multi.ngo.signIn()`. */
export const test = base.extend<{ multi: MultiContext }>({
  multi: async ({ browser, baseURL }, use) => {
    const donor = await createRoleSession(browser, baseURL, "DONOR_ADMIN");
    const ngo = await createRoleSession(browser, baseURL, "NGO_ADMIN");
    try {
      await use({ donor, ngo });
    } finally {
      await donor.context.close();
      await ngo.context.close();
    }
  },
});

export { expect };
