// DELIBERATE VIOLATION (Requirement 2.7: shared/testing from non-test code).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs, which lints this file as if it lived at the path below.
// @lint-as libs/frontend/features/donor/src/lib/kit.ts
import * as testKit from "@pantryloop/frontend/shared/testing";

export const kit = testKit;
