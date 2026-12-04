import { DestroyRef, Injectable, inject, signal } from "@angular/core";
import { NETWORK_STATUS } from "@pantryloop/frontend/core/platform";

/**
 * Connectivity as the Platform_Layer reports it (Requirements 7.7, 23.5, 23.6, 23.7).
 *
 * One signal for the Shell offline state and for `plDisableWhenOffline`. The signal comes from the
 * `NETWORK_STATUS` port only, never from `navigator` directly. Without a provider the app counts as
 * online. Nothing is stored or queued while offline.
 */
// @no-session-data: online/offline flag from the platform port only; no user identity or data
@Injectable({ providedIn: "root" })
export class ConnectivityService {
  private readonly network = inject(NETWORK_STATUS, { optional: true });
  private readonly state = signal(this.network?.online ?? true);

  /** `true` until the port reports no connectivity. */
  readonly online = this.state.asReadonly();

  constructor() {
    if (this.network !== null) {
      const off = this.network.onChange((value) => {
        this.state.set(value);
      });
      inject(DestroyRef).onDestroy(off);
      // Connectivity may have changed between reading the initial value and subscribing.
      this.state.set(this.network.online);
    }
  }
}
