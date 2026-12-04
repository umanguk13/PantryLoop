// COMPLIANT (Requirement 2.6: HttpClient outside core/api).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs, which lints this file as if it lived at the path below.
// @lint-as libs/frontend/core/api/src/lib/http.ts
import { HttpClient } from "@angular/common/http";

export type Http = HttpClient;
