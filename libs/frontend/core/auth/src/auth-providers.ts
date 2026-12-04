/**
 * Angular wiring for `DefaultAuthAdapter` (Requirement 15.5).
 *
 * Needs `SESSION_STRATEGY`, `AUTH_CONFIG`, `AUTH_CONTEXT_SOURCE`. Optional: `AUTH_REFRESH_LOCK`
 * (web provides the Web Locks lock), `LIFECYCLE` (Capacitor), `ON_SESSION_CLEARED`.
 */
import { DestroyRef, inject, type Provider } from "@angular/core";
import { LIFECYCLE } from "@pantryloop/frontend/core/platform";
import { AUTH_ADAPTER } from "./auth-adapter.ts";
import { AUTH_CONFIG } from "./auth-config.ts";
import { AUTH_CONTEXT_SOURCE } from "./auth-context-source.ts";
import { DefaultAuthAdapter } from "./default-auth-adapter.ts";
import { AUTH_REFRESH_LOCK } from "./refresh-lock.ts";
import {
  ON_ORGANIZATION_CHANGED,
  ON_SESSION_CLEARED,
} from "./session-scope.ts";
import { SESSION_STRATEGY } from "./session-strategy.ts";

export function provideAuthAdapter(): Provider[] {
  return [
    {
      provide: AUTH_ADAPTER,
      useFactory: () => {
        const refreshLock = inject(AUTH_REFRESH_LOCK, { optional: true });
        const strategy = inject(SESSION_STRATEGY);
        // The adapter uses the lifecycle only when the strategy suspends renewal in the background
        // (Capacitor). Injecting it otherwise would throw during start-up on web, because the
        // platform adapters are not ready until an app initializer has run.
        const lifecycle = strategy.suspendsRenewalInBackground
          ? inject(LIFECYCLE, { optional: true })
          : null;
        const onSessionCleared = inject(ON_SESSION_CLEARED, { optional: true });
        const onOrganizationChanged = inject(ON_ORGANIZATION_CHANGED, {
          optional: true,
        });
        const adapter = new DefaultAuthAdapter({
          strategy,
          config: inject(AUTH_CONFIG),
          contextSource: inject(AUTH_CONTEXT_SOURCE),
          ...(refreshLock === null ? {} : { refreshLock }),
          ...(lifecycle === null ? {} : { lifecycle }),
          ...(onSessionCleared === null ? {} : { onSessionCleared }),
          ...(onOrganizationChanged === null ? {} : { onOrganizationChanged }),
        });
        inject(DestroyRef, { optional: true })?.onDestroy(() =>
          adapter.dispose(),
        );
        return adapter;
      },
    },
  ];
}
