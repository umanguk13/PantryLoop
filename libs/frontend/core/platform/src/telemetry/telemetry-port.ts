/**
 * Telemetry_Port (Requirements 8.1, 29.6, 33.4, 33.5, NFR-5).
 *
 * Accepts only events from a closed, typed list. Locations are route
 * templates (`/donations/:id`), never concrete URLs with identifiers.
 * Every event is redacted before it reaches a sink. The default
 * implementation is a no-op and PL-001 ships no third-party analytics.
 */
import { redact } from "@pantryloop/frontend/shared/utilities";

/** Closed list of event types. Extending it is a reviewed change. */
export const TELEMETRY_EVENT_TYPES = [
  "ui-error",
  "api-error",
  "i18n-missing-key",
  "navigation-timing",
] as const;
export type TelemetryEventType = (typeof TELEMETRY_EVENT_TYPES)[number];

/** A route template such as `/donations/:id`. Never a concrete URL. */
export type RouteTemplate = string;

export interface UiErrorEvent {
  readonly type: "ui-error";
  readonly routeTemplate: RouteTemplate;
  readonly errorName: string;
  readonly message: string;
  readonly correlationId?: string;
}

export interface ApiErrorEvent {
  readonly type: "api-error";
  /** Gateway route template, for example `/api/v1/donations/:id`. */
  readonly routeTemplate: RouteTemplate;
  readonly method: string;
  readonly status: number;
  /** Stable error code from the error envelope. */
  readonly code: string;
  readonly correlationId?: string;
}

export interface I18nMissingKeyEvent {
  readonly type: "i18n-missing-key";
  readonly translationKey: string;
  readonly locale: string;
}

export interface NavigationTimingEvent {
  readonly type: "navigation-timing";
  readonly routeTemplate: RouteTemplate;
  /** Milliseconds. */
  readonly durationMs: number;
}

export type TelemetryEvent =
  UiErrorEvent | ApiErrorEvent | I18nMissingKeyEvent | NavigationTimingEvent;

export interface TelemetryPort {
  /** Never throws. Events that violate the contract are dropped. */
  record(event: TelemetryEvent): void;
}

// --------------------------------------------------------- route templates

const PARAM_SEGMENT = /^:[A-Za-z][A-Za-z0-9_]*$/;
const LITERAL_SEGMENT = /^[A-Za-z][A-Za-z0-9_-]*$/;
const UUID_LIKE =
  /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i;
const LONG_HEX = /^[0-9a-f]{16,}$/i;
const MAX_TEMPLATE_LENGTH = 200;

/**
 * True only for a path made of literal segments and `:param` segments.
 * Rejects absolute URLs, queries, fragments, digits-only or identifier-like
 * literal segments, and anything else that could carry an identifier.
 */
export function isRouteTemplate(value: unknown): value is RouteTemplate {
  if (typeof value !== "string" || value.length > MAX_TEMPLATE_LENGTH)
    return false;
  if (value === "/") return true;
  if (!value.startsWith("/") || value.endsWith("/")) return false;
  const segments = value.slice(1).split("/");
  return segments.every(
    (segment) =>
      PARAM_SEGMENT.test(segment) ||
      (LITERAL_SEGMENT.test(segment) &&
        !UUID_LIKE.test(segment) &&
        !LONG_HEX.test(segment)),
  );
}

const KNOWN_TYPES: readonly string[] = TELEMETRY_EVENT_TYPES;

/** Runtime guard for the closed list and the route-template rule. */
export function isValidTelemetryEvent(event: unknown): event is TelemetryEvent {
  if (typeof event !== "object" || event === null) return false;
  const candidate = event as { type?: unknown; routeTemplate?: unknown };
  if (
    typeof candidate.type !== "string" ||
    !KNOWN_TYPES.includes(candidate.type)
  ) {
    return false;
  }
  if (candidate.type !== "i18n-missing-key") {
    return isRouteTemplate(candidate.routeTemplate);
  }
  return true;
}

// ---------------------------------------------------------- implementations

/** Default implementation: discards every event. */
export const NOOP_TELEMETRY: TelemetryPort = Object.freeze({
  record(): void {
    // Intentionally empty.
  },
});

export type TelemetrySink = (event: Readonly<Record<string, unknown>>) => void;

/**
 * Wraps a sink so that every event is validated against the closed list,
 * redacted by the shared `redact` function, and only then delivered.
 * Sink failures never reach the caller.
 */
export function createRedactingTelemetry(sink: TelemetrySink): TelemetryPort {
  return {
    record(event: TelemetryEvent): void {
      try {
        if (!isValidTelemetryEvent(event)) return;
        const safe = redact(event);
        if (typeof safe !== "object" || safe === null) return;
        sink(safe as Record<string, unknown>);
      } catch {
        // Telemetry must never break the application.
      }
    },
  };
}
