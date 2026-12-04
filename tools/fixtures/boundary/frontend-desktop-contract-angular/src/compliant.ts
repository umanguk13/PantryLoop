// COMPLIANT (Requirement 2.8: @angular/* in desktop-contract and apps/frontend/desktop).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs, which lints this file as if it lived at the path below.
// @lint-as libs/frontend/core/platform/src/desktop-contract/channels.ts
// The desktop contract is framework-free: plain types and constants only.
export const DESKTOP_CHANNELS = ["app:version"] as const;
