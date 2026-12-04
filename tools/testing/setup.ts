// Vitest setup file: makes 100 iterations the floor even for tests that call fc.assert directly.
// Partially compiled Angular packages (for example @angular/router, imported by the core/auth route guards)
// need the JIT compiler in unit tests.
import "@angular/compiler";
import fc from "fast-check";
import { MIN_PROPERTY_RUNS } from "./src/property.ts";

fc.configureGlobal({ numRuns: MIN_PROPERTY_RUNS });
