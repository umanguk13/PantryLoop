import { defineConfig } from "@playwright/test";

/**
 * Real-browser layout measurement for the Shell stylesheet (PL-001 task 25.5).
 * Run: `pnpm nx run core-layout:test:layout`.
 *
 * Browser: system Google Chrome by default (`channel: "chrome"`), so nothing is downloaded. Set
 * `PL_PLAYWRIGHT_CHANNEL=msedge` for Edge, or `PL_PLAYWRIGHT_CHANNEL=` (empty) to use the
 * Chromium that `pnpm exec playwright install chromium` downloads.
 */
const channel = process.env["PL_PLAYWRIGHT_CHANNEL"] ?? "chrome";

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  fullyParallel: true,
  reporter: [["list"]],
  outputDir: "../coverage/layout-e2e-results",
  use: channel === "" ? {} : { channel },
});
