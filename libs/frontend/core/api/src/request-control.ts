/**
 * Registers the whole `API_INTERCEPTORS` pipeline (tasks 19.6, 19.13, 19.14) in one defined order.
 * `ApiClient` makes earlier entries wrap later ones, so this is outermost first:
 *
 *  1. de-duplication: identical in-flight GETs share one result, so duplicates never take a slot
 *     and never start a second refresh or retry loop.
 *  2. write block (23.2): rejects a mutating request locally while the app's WriteBlocker says the\n *     active organization is suspended. Outside the outcome interceptor, so it is not republished.\n *  3. outcome publishing (23.2): publishes the FINAL 401/403/503 outcome to ApiOutcomeBus. It wraps\n *     refresh replay, so a refreshed-and-replayed request publishes nothing. /auth/session is skipped.\n *  4. refresh replay (19.13): on `TOKEN_EXPIRED`, one shared refresh, then one replay. It wraps
 *     retry, concurrency and timeout, so the replay gets its own retry budget, queue slot and
 *     timer. It is a no-op until the app provides `API_TOKEN_REFRESHER`.
 *  5. retry (19.14): GET and HEAD only. It wraps concurrency and timeout, so each attempt queues
 *     and times out separately and backoff waits hold no slot.
 *  6. concurrency cap per host.
 *  7. timeout (innermost, so queue time does not count against it).
 *  then the transport.
 *
 * Timeouts and the concurrency cap come from the runtime settings, with proposed defaults.
 */
import {
  inject,
  makeEnvironmentProviders,
  type EnvironmentProviders,
} from "@angular/core";
import { API_INTERCEPTORS } from "./api-client.ts";
import {
  outcomeInterceptorProvider,
  writeBlockInterceptorProvider,
} from "./api-outcome-interceptor.ts";
import { createConcurrencyInterceptor } from "./concurrency-interceptor.ts";
import { createDedupeInterceptor } from "./dedupe-interceptor.ts";
import { refreshReplayInterceptorProvider } from "./refresh-replay-interceptor.ts";
import { API_RUNTIME_CONFIG } from "./request-context.ts";
import { retryInterceptorProvider } from "./retry-interceptor.ts";
import { createTimeoutInterceptor } from "./timeout-interceptor.ts";

export const provideRequestControl = (): EnvironmentProviders =>
  makeEnvironmentProviders([
    {
      provide: API_INTERCEPTORS,
      multi: true,
      useFactory: createDedupeInterceptor,
    },
    writeBlockInterceptorProvider(),
    outcomeInterceptorProvider(),
    refreshReplayInterceptorProvider(),
    retryInterceptorProvider(),
    {
      provide: API_INTERCEPTORS,
      multi: true,
      useFactory: () => {
        const maxPerHost =
          inject(API_RUNTIME_CONFIG).maxConcurrentRequestsPerHost;
        return createConcurrencyInterceptor(
          maxPerHost === undefined ? {} : { maxPerHost },
        );
      },
    },
    {
      provide: API_INTERCEPTORS,
      multi: true,
      useFactory: () => {
        const timeoutsMs = inject(API_RUNTIME_CONFIG).requestTimeoutsMs;
        return createTimeoutInterceptor(
          timeoutsMs === undefined ? {} : { timeoutsMs },
        );
      },
    },
  ]);
