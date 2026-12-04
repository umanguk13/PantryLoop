import { defineConfig } from "@playwright/test";

/**
 * Electron smoke test (PL-001 task 39.7). Separate from the browser E2E_Suite config: it needs no
 * web server and no browser channel. Run: `pnpm nx run e2e:e2e-electron` (builds `desktop` first).
 */
export default defineConfig({
  testDir: "electron",
  testMatch: "*.spec.ts",
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  outputDir: "../../../coverage/frontend-e2e-electron-results",
  timeout: 60_000,
});
