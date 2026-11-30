// DELIBERATE VIOLATION: layer:core imports layer:feature (Requirement 2.2).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs.
import { frontendTargetFeatureNgo } from "@pantryloop-fixture/frontend-target-feature-ngo";

export const frontendLayerOrderViolation = frontendTargetFeatureNgo;
