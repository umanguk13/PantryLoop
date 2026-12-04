// Shared Vitest configuration for every frontend project (PL-001 Requirement 30.1, 30.5).
// Each project's `test` target runs `vitest run --config <this file>` with the project directory
// as cwd, so `root`, the test glob and the coverage output are all per project.
//
// Coverage: reported per project into `<project>/coverage`. There is deliberately NO numeric
// threshold (Requirement 30.5): coverage is information, not a gate.
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

const propertyHelper = fileURLToPath(
  new URL("./src/property.ts", import.meta.url),
);
const sharedUtilities = fileURLToPath(
  new URL("../../libs/frontend/shared/utilities/src/index.ts", import.meta.url),
);
const sharedModels = fileURLToPath(
  new URL("../../libs/frontend/shared/models/src/index.ts", import.meta.url),
);
const corePlatform = fileURLToPath(
  new URL("../../libs/frontend/core/platform/src/index.ts", import.meta.url),
);
const corePlatformTesting = fileURLToPath(
  new URL(
    "../../libs/frontend/core/platform/src/testing/index.ts",
    import.meta.url,
  ),
);
const desktopContract = fileURLToPath(
  new URL(
    "../../libs/frontend/core/platform/src/desktop-contract/index.ts",
    import.meta.url,
  ),
);
const coreAuth = fileURLToPath(
  new URL("../../libs/frontend/core/auth/src/index.ts", import.meta.url),
);
const coreAuthTesting = fileURLToPath(
  new URL(
    "../../libs/frontend/core/auth/src/testing/index.ts",
    import.meta.url,
  ),
);
const coreApi = fileURLToPath(
  new URL("../../libs/frontend/core/api/src/index.ts", import.meta.url),
);
const corePermissions = fileURLToPath(
  new URL("../../libs/frontend/core/permissions/src/index.ts", import.meta.url),
);
const coreI18n = fileURLToPath(
  new URL("../../libs/frontend/core/i18n/src/index.ts", import.meta.url),
);
const coreLayout = fileURLToPath(
  new URL("../../libs/frontend/core/layout/src/index.ts", import.meta.url),
);
const sharedUi = fileURLToPath(
  new URL("../../libs/frontend/shared/ui/src/index.ts", import.meta.url),
);
const sharedForms = fileURLToPath(
  new URL("../../libs/frontend/shared/forms/src/index.ts", import.meta.url),
);
const sharedValidation = fileURLToPath(
  new URL(
    "../../libs/frontend/shared/validation/src/index.ts",
    import.meta.url,
  ),
);
const sharedTesting = fileURLToPath(
  new URL("../../libs/frontend/shared/testing/src/index.ts", import.meta.url),
);
const setupFile = fileURLToPath(new URL("./setup.ts", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@pantryloop\/frontend\/features\/([a-z0-9-]+)$/,
        replacement: join(
          fileURLToPath(
            new URL("../../libs/frontend/features/", import.meta.url),
          ),
          "$1",
          "src",
          "index.ts",
        ),
      },
      {
        find: "@pantryloop/frontend-test-tools/property",
        replacement: propertyHelper,
      },
      {
        find: "@pantryloop/frontend/shared/utilities",
        replacement: sharedUtilities,
      },
      {
        find: /^@pantryloop\/frontend\/shared\/models$/,
        replacement: sharedModels,
      },
      {
        find: /^@pantryloop\/frontend\/shared\/validation$/,
        replacement: sharedValidation,
      },
      // Test-only use from `core/auth` (non-disclosure DOM comparison, task 23.3).
      { find: /^@pantryloop\/frontend\/shared\/ui$/, replacement: sharedUi },
      // `apps/frontend/web` development gallery renders form fields (task 28.8).
      {
        find: /^@pantryloop\/frontend\/shared\/forms$/,
        replacement: sharedForms,
      },
      {
        find: /^@pantryloop\/frontend\/shared\/testing$/,
        replacement: sharedTesting,
      },
      // Framework-free IPC contract, used by `apps/frontend/desktop` (task 37.1).
      {
        find: /^@pantryloop\/frontend\/core\/platform\/desktop-contract$/,
        replacement: desktopContract,
      },
      // Exact match only: `core/platform/desktop-contract` must not be rewritten.
      {
        find: "@pantryloop/frontend/core/platform/testing",
        replacement: corePlatformTesting,
      },
      {
        find: /^@pantryloop\/frontend\/core\/platform$/,
        replacement: corePlatform,
      },
      // Test-only use from `core/auth` (ApiClient integration tests). `core/api` never imports `core/auth`.
      { find: /^@pantryloop\/frontend\/core\/api$/, replacement: coreApi },
      {
        find: "@pantryloop/frontend/core/auth/testing",
        replacement: coreAuthTesting,
      },
      { find: /^@pantryloop\/frontend\/core\/auth$/, replacement: coreAuth },
      // `core/layout` Shell translates and switches language through `core/i18n` (task 25.2).
      { find: /^@pantryloop\/frontend\/core\/i18n$/, replacement: coreI18n },
      // `apps/frontend/web` composes the Shell (task 28.1).
      {
        find: /^@pantryloop\/frontend\/core\/layout$/,
        replacement: coreLayout,
      },
      // `core/auth` route guards use the pure predicates (design.md catalogue amendment, task 23.1).
      {
        find: /^@pantryloop\/frontend\/core\/permissions$/,
        replacement: corePermissions,
      },
    ],
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "jsdom",
    setupFiles: [setupFile],
    passWithNoTests: false,
    coverage: {
      provider: "v8",
      enabled: true,
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/**/*.d.ts"],
      reporter: ["text-summary", "json-summary", "html"],
      reportsDirectory: "coverage",
      // No `thresholds` key on purpose.
    },
  },
});
