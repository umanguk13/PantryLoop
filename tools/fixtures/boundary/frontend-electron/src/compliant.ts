// COMPLIANT (Requirement 2.4: electron outside apps/frontend/desktop).
// Never linted by the normal run (tools/fixtures/** is ignored in eslint.config.mjs).
// Proven by tools/scripts/boundary-fixture-frontend.test.mjs, which lints this file as if it lived at the path below.
// @lint-as apps/frontend/desktop/src/main.ts
import { ipcRenderer } from "electron";

export const channel = ipcRenderer;
