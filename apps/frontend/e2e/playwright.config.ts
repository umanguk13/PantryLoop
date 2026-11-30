import { defineConfig, devices } from "@playwright/test";

/**
 * E2E_Suite (PL-001 task 28.6, extended by task 42). Serves the production web build with a
 * tiny static server and drives it in a real browser.
 * Run: `pnpm nx run e2e:e2e` (builds `web` first).
 *
 * Browser: system Google Chrome by default (`channel: "chrome"`), so nothing is downloaded. Set
 * `PL_PLAYWRIGHT_CHANNEL=msedge` for Edge, or `PL_PLAYWRIGHT_CHANNEL=` (empty) to use the
 * Chromium that `pnpm exec playwright install chromium` downloads.
 *
 * Projects (PL-001 task 44.3): `chromium` runs the full suite. `firefox` and `webkit` run only
 * tests tagged `@smoke` in their title (the sign-in smoke test). Pick one with `--project=<name>`.
 * The channel setting applies to `chromium` only.
 */
const channel = process.env["PL_PLAYWRIGHT_CHANNEL"] ?? "chrome";
const port = Number(process.env["PL_E2E_PORT"] ?? 4300);

export default defineConfig({
  testDir: "src",
  testMatch: "*.spec.ts",
  fullyParallel: true,
  reporter: [["list"]],
  outputDir: "../../../coverage/frontend-e2e-results",
  // The timeout case waits for the loader's 10 s limit.
  timeout: 45_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(channel === "" ? {} : { channel }),
      },
    },
    {
      name: "firefox",
      grep: /@smoke/,
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      grep: /@smoke/,
      use: { ...devices["Desktop Safari"] },
    },
  ],
  webServer: {
    command: "node static-server.mjs",
    url: `http://127.0.0.1:${port}/index.html`,
    reuseExistingServer: false,
    env: { PL_E2E_PORT: String(port) },
  },
});
