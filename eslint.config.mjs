import { boundaryConfig } from "./tools/eslint/boundaries.mjs";
import { frontendConfig } from "./tools/eslint/frontend.mjs";

export default [
  ...boundaryConfig,
  ...frontendConfig,
  {
    // The boundary fixture is linted only by its own test (tools/scripts/boundary-fixture.test.mjs).
    ignores: [
      "**/dist",
      "**/node_modules",
      "**/.nx",
      "tools/fixtures/**",
      "libs/frontend/core/api/src/generated/**",
      "apps/services/*/src/modules/*/infrastructure/prisma/generated/**",
    ],
  },
];
