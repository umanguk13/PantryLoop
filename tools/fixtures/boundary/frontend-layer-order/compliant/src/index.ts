// COMPLIANT: layer:feature imports layer:core (downward).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs.
import { frontendTargetCore } from "@pantryloop-fixture/frontend-target-core";

export const frontendLayerOrderCompliant = frontendTargetCore;
