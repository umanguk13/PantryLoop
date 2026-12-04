// DELIBERATE VIOLATION: feature:donor imports feature:ngo (Requirement 2.3).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs.
import { frontendTargetFeatureNgo } from "@pantryloop-fixture/frontend-target-feature-ngo";

export const frontendFeatureIsolationViolation = frontendTargetFeatureNgo;
