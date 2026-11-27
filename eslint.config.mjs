import { boundaryConfig } from "./tools/eslint/boundaries.mjs";

export default [
  ...boundaryConfig,
  {
    // The boundary fixture is linted only by its own test (tools/scripts/boundary-fixture.test.mjs).
    ignores: ["**/dist", "**/node_modules", "**/.nx", "tools/fixtures/**"],
  },
];
