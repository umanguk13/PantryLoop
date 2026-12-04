import {
  ErrorHandler,
  Injectable,
  Injector,
  inject,
  type Provider,
} from "@angular/core";
import {
  NavigationError,
  Router,
  type ActivatedRouteSnapshot,
} from "@angular/router";
import {
  LOGGER,
  TELEMETRY,
  createRedactingTelemetry,
  isRouteTemplate,
} from "@pantryloop/frontend/core/platform";
import { isApiError } from "@pantryloop/frontend/shared/models";
import { generateCorrelationId } from "@pantryloop/frontend/shared/utilities";
import { ErrorNoticeService } from "./error-notice.service.ts";

/** A correlation ID is shown to the user only when it has this opaque shape. */
const SAFE_CORRELATION_ID = /^[A-Za-z0-9._-]{8,128}$/;
const MAX_MESSAGE_LENGTH = 200;

/** `ApiError.correlationId` when present and safe to display, otherwise a fresh ID. */
export function correlationIdFor(error: unknown): string {
  if (
    isApiError(error) &&
    error.correlationId !== undefined &&
    SAFE_CORRELATION_ID.test(error.correlationId)
  ) {
    return error.correlationId;
  }
  return generateCorrelationId();
}

/**
 * Route template of the current route, such as `/donations/:id`. It is built from the route
 * configuration, never from the URL, so it holds no identifier. Falls back to `/`.
 */
export function currentRouteTemplate(router: Router): string {
  const segments: string[] = [];
  for (
    let route: ActivatedRouteSnapshot | null = router.routerState.snapshot.root;
    route !== null;
    route = route.firstChild
  ) {
    const path = route.routeConfig?.path;
    if (path !== undefined && path !== "") segments.push(path);
  }
  const template = segments.length === 0 ? "/" : `/${segments.join("/")}`;
  return isRouteTemplate(template) ? template : "/";
}

function describe(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return { name: error.name, message: error.message };
  }
  if (isApiError(error)) return { name: "ApiError", message: error.code };
  return { name: "UnknownError", message: "Unknown error" };
}

/**
 * The one global error handler (Requirements 8.1, 8.6, 8.7).
 *
 * For every unhandled error it records a `ui-error` event through the Telemetry_Port, which
 * redacts it, and shows the generic notice with a fresh correlation ID, or the one carried by an
 * `ApiError`. Neither the message nor the stack is ever shown or stored in the notice.
 */
// @no-session-data: holds only injected ports; the notice state lives in ErrorNoticeService
@Injectable({ providedIn: "root" })
export class GlobalErrorHandler implements ErrorHandler {
  private readonly injector = inject(Injector);
  private readonly telemetry = inject(TELEMETRY);

  handleError(error: unknown, retryUrl?: string): void {
    try {
      const router = this.injector.get(Router);
      const correlationId = correlationIdFor(error);
      const { name, message } = describe(error);
      this.telemetry.record({
        type: "ui-error",
        routeTemplate: currentRouteTemplate(router),
        errorName: name,
        message: message.slice(0, MAX_MESSAGE_LENGTH),
        correlationId,
      });
      this.injector
        .get(ErrorNoticeService)
        .show(correlationId, retryUrl ?? router.url);
    } catch {
      // The error handler must never throw.
    }
  }

  /** Router hook: a failed navigation shows the same notice, and retry repeats that navigation. */
  handleNavigationError(event: NavigationError): void {
    this.handleError(event.error, event.url);
  }
}

/** Passed to `withNavigationErrorHandler` in the router configuration. */
export function handleNavigationError(event: NavigationError): void {
  inject(GlobalErrorHandler).handleNavigationError(event);
}

/**
 * Providers for the global error handler. Pair with `provideBrowserGlobalErrorListeners()` so
 * `window` error and unhandled-rejection events reach the handler, and with
 * `withNavigationErrorHandler(handleNavigationError)` on the router.
 *
 * The Telemetry_Port default is a no-op. The app wires a redacting sink that writes through the
 * redacting JSON logger. No third-party analytics (Requirement NFR-5).
 */
export function provideGlobalErrorHandling(): Provider[] {
  return [
    {
      provide: TELEMETRY,
      useFactory: () => {
        const logger = inject(LOGGER);
        return createRedactingTelemetry((event) => {
          logger.error("ui-telemetry", event);
        });
      },
    },
    { provide: ErrorHandler, useExisting: GlobalErrorHandler },
  ];
}
