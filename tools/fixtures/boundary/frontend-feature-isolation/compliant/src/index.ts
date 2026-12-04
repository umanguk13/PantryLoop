// COMPLIANT: a feature imports only core/shared libraries.
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs.
import { frontendTargetCore } from "@pantryloop-fixture/frontend-target-core";

export const frontendFeatureIsolationCompliant = frontendTargetCore;
