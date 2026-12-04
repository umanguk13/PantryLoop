// Validates: Requirements 4.2
// Configuration-error page against the production build. `config.json` is controlled per test
// with Playwright routes. Task 42.2 extends this suite.
import { join } from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";

// Playwright runs with apps/frontend/e2e as cwd (see the `e2e` target).
const AXE_PATH = join(
  process.cwd(),
  "../../../node_modules/axe-core/axe.min.js",
);

const VALID_CONFIG = {
  apiBaseUrl: "http://localhost:3000",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en", "gu", "hi"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
};

// A recognisable value that must never reach the page, a request or the console.
const SENTINEL = "https://secret-gateway.invalid";

type ConfigCase = {
  readonly name: string;
  readonly respond: (route: Route) => Promise<void> | void;
};

const FAILING_CASES: readonly ConfigCase[] = [
  {
    name: "missing (404)",
    respond: (r) => r.fulfill({ status: 404, body: "" }),
  },
  {
    name: "invalid JSON",
    respond: (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: `{ not json ${SENTINEL}`,
      }),
  },
  {
    name: "schema-invalid",
    respond: (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...VALID_CONFIG,
          apiBaseUrl: SENTINEL,
          defaultLocale: "xx",
        }),
      }),
  },
  {
    name: "unreachable (server error 500)",
    respond: (r) => r.fulfill({ status: 500, body: SENTINEL }),
  },
  {
    name: "unreachable (connection failed)",
    respond: (r) => r.abort("connectionrefused"),
  },
  {
    // Never answered: the loader gives up after 10 s.
    name: "timeout (no response)",
    respond: () => undefined,
  },
];

async function watch(
  page: Page,
): Promise<{ urls: string[]; console: string[] }> {
  const seen = { urls: [] as string[], console: [] as string[] };
  page.on("request", (request) => seen.urls.push(request.url()));
  page.on("console", (message) => seen.console.push(message.text()));
  return seen;
}

for (const failing of FAILING_CASES) {
  test.describe(`configuration error: ${failing.name}`, () => {
    test("renders the fixed error page and never starts the Shell", async ({
      page,
    }) => {
      const seen = await watch(page);
      await page.route("**/config.json", failing.respond);
      await page.goto("/");

      const heading = page.getByRole("heading", { level: 1 });
      await expect(heading).toHaveText("PantryLoop cannot start", {
        timeout: 20_000,
      });
      await expect(heading).toBeFocused();

      const alert = page.getByRole("alert");
      await expect(alert).toHaveCount(1);
      await expect(alert).toContainText("not configured correctly");

      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.locator("pl-shell")).toHaveCount(0);
      await expect(page.locator("pl-app")).toHaveCount(0);

      // No configuration value or error detail on the page, in requests or in the console.
      const text = await page.locator("body").innerText();
      expect(text).not.toContain(SENTINEL);
      expect(text).not.toContain("localhost:3000");
      expect(seen.console.join("\n")).not.toContain(SENTINEL);

      // No translation catalogue or API request: only the static bundle and config.json.
      const origin = new URL(page.url()).origin;
      expect(seen.urls.filter((u) => u.includes("/assets/i18n"))).toEqual([]);
      expect(seen.urls.filter((u) => !u.startsWith(origin))).toEqual([]);
      expect(seen.urls.filter((u) => u.includes("/api/"))).toEqual([]);
    });

    test("has no serious or critical accessibility violations", async ({
      page,
    }) => {
      await page.route("**/config.json", failing.respond);
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "PantryLoop cannot start",
        {
          timeout: 20_000,
        },
      );
      await page.addScriptTag({ path: AXE_PATH });
      const violations = await page.evaluate(async () => {
        const axe = (
          window as unknown as {
            axe: {
              run: () => Promise<{
                violations: { id: string; impact: string | null }[];
              }>;
            };
          }
        ).axe;
        return (await axe.run()).violations
          .filter((v) => v.impact === "serious" || v.impact === "critical")
          .map((v) => v.id);
      });
      expect(violations).toEqual([]);
    });

    test("the retry link reloads the page and requests config.json again", async ({
      page,
    }) => {
      let attempts = 0;
      await page.route("**/config.json", (route) => {
        attempts += 1;
        return failing.respond(route);
      });
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "PantryLoop cannot start",
        {
          timeout: 20_000,
        },
      );
      const before = attempts;
      await page.getByRole("link", { name: "Try again" }).click();
      await expect.poll(() => attempts).toBeGreaterThan(before);
    });
  });
}

test.describe("valid configuration", () => {
  test("bootstraps the Shell on an unguarded route and shows no error page", async ({
    page,
  }) => {
    await page.route("**/config.json", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(VALID_CONFIG),
      }),
    );
    // Unknown URL: the not-found route is outside the guarded branch, so it does not wait for
    // session restore (wired in task 30.2).
    await page.goto("/no-such-page");

    await expect(page.locator("pl-shell")).toHaveCount(1);
    await expect(
      page.getByRole("heading", { name: "PantryLoop cannot start" }),
    ).toHaveCount(0);
    await expect(page.locator("main h1")).toBeVisible();
  });
});
