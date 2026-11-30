import { InjectionToken } from "@angular/core";
import type { Logger } from "./console-logger.ts";
import { createConsoleLogger } from "./console-logger.ts";
import type { TelemetryPort } from "./telemetry-port.ts";
import { NOOP_TELEMETRY } from "./telemetry-port.ts";

/** Telemetry_Port. Defaults to the no-op implementation (Requirement NFR-5). */
export const TELEMETRY = new InjectionToken<TelemetryPort>("TELEMETRY", {
  providedIn: "root",
  factory: () => NOOP_TELEMETRY,
});

/** Redacting JSON console logger. */
export const LOGGER = new InjectionToken<Logger>("LOGGER", {
  providedIn: "root",
  factory: () => createConsoleLogger(),
});
