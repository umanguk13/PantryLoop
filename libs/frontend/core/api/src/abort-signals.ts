/**
 * Cancellation helpers (Requirement 20.2). A component ties its reads to its lifetime with
 * `abortOnDestroy`, and to route supersession with `abortOnNavigation`. Pass the result as
 * `signal` in the request spec. An aborted request rejects with an `ApiError` of kind `cancelled`.
 */
import type { DestroyRef } from "@angular/core";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import type { Observable } from "rxjs";
import { normalizeNonEnvelopeFailure } from "./error-normalizer.ts";

export const cancelledError = (correlationId?: string): ApiError =>
  normalizeNonEnvelopeFailure({
    kind: "cancelled",
    correlationIdHeader: correlationId,
  });

/** A signal that aborts when any given signal aborts. Returns undefined when none is given. */
export const mergeAbortSignals = (
  ...signals: readonly (AbortSignal | undefined)[]
): AbortSignal | undefined => {
  const present = signals.filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  const controller = new AbortController();
  const abort = (): void => {
    for (const signal of present) signal.removeEventListener("abort", abort);
    controller.abort();
  };
  for (const signal of present) {
    if (signal.aborted) {
      abort();
      break;
    }
    signal.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
};

/** A signal that aborts when the component or service that owns `destroyRef` is destroyed. */
export const abortOnDestroy = (destroyRef: DestroyRef): AbortSignal => {
  const controller = new AbortController();
  destroyRef.onDestroy(() => controller.abort());
  return controller.signal;
};

/**
 * A signal that aborts on the first emission of `navigationStarts`, or when `destroyRef` is
 * destroyed. Pass `router.events.pipe(filter((e) => e instanceof NavigationStart))`.
 */
export const abortOnNavigation = (
  navigationStarts: Observable<unknown>,
  destroyRef: DestroyRef,
): AbortSignal => {
  const controller = new AbortController();
  const subscription = navigationStarts.subscribe(() => controller.abort());
  destroyRef.onDestroy(() => {
    subscription.unsubscribe();
    controller.abort();
  });
  return controller.signal;
};
