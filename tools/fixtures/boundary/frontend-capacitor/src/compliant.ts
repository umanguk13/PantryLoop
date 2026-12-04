// COMPLIANT (Requirement 2.4: @capacitor/* outside core/platform and apps/frontend/mobile).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs, which lints this file as if it lived at the path below.
// @lint-as libs/frontend/core/platform/src/lib/capture.ts
import { Camera } from "@capacitor/camera";

export const capture = () => Camera.getPhoto;
