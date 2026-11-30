// DELIBERATE VIOLATION: scope:frontend imports a scope:shared library (Requirement 2.1).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs.
import { sharedTarget } from "@pantryloop-fixture/shared-target";

export const frontendScopeViolation = sharedTarget;
