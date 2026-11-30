// COMPLIANT (Requirement 9.5: @angular/material and @angular/cdk only inside libs/frontend/shared/ui).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs, which lints this file as if it lived at the path below.
// @lint-as libs/frontend/shared/ui/src/lib/button.ts
import { MatButton } from "@angular/material/button";
import { Overlay } from "@angular/cdk/overlay";
export const kit = [MatButton, Overlay];
