import "@angular/compiler";
import { getTestBed } from "@angular/core/testing";
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from "@angular/platform-browser/testing";

let initialized = false;

/** Initializes the Angular test environment once per test file. Components use JIT here. */
export function initAngularTestEnvironment(): void {
  if (initialized) return;
  initialized = true;
  getTestBed().initTestEnvironment(
    BrowserTestingModule,
    platformBrowserTesting(),
  );
}
