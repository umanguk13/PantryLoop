/**
 * `DefaultAuthAdapter`: the one `AuthAdapter` implementation for every platform
 * (Requirements 15.1, 15.2, 15.5, 15.6, 16.6, 16.7, 16.8).
 *
 * It owns session state and delegates platform differences to a `SessionStrategy`:
 * - The access token lives only in this object's memory.
 * - `refresh()` is single-flight: concurrent callers share one renewal, and every renewal runs
 *   inside a `RefreshLock` so two web tabs do not race on the single-use cookie.
 * - A proactive refresh fires `refreshSafetyMarginSeconds` before expiry. The expiry comes from the
 *   Gateway response (`SessionGrant.expiresAt`). The token is never decoded.
 * - When the strategy suspends renewal in the background (Capacitor) the timer pauses on
 *   `background`/`pause` and resumes on `foreground`/`resume`, refreshing at once when the token is
 *   inside the margin.
 * - A rejected or reused refresh ends the session: credentials and context are cleared, the
 *   `ON_SESSION_CLEARED` hook runs, then `stateChanged(unauthenticated)` and `sessionEnded` are
 *   emitted. A transient failure keeps the credential: the session stays `authenticated` while the
 *   token is valid and moves to `reauthRequired` once it is not.
 */
import { BehaviorSubject, Subject, type Observable } from "rxjs";
import type {
  AuthState,
  Membership,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import type {
  LifecycleEvent,
  LifecyclePort,
} from "@pantryloop/frontend/core/platform";
import type {
  AuthAdapter,
  AuthOperationResult,
  AuthTransitionReason,
  LoginCredentials,
  SessionEvent,
} from "./auth-adapter.ts";
import { canTransition, transitionRequiresReason } from "./auth-state.ts";
import { assertValidAuthConfig, type AuthConfig } from "./auth-config.ts";
import {
  isTransientContextFailure,
  type AuthContextResult,
  type AuthContextSource,
} from "./auth-context-source.ts";
import {
  AUTH_REFRESH_LOCK_NAME,
  NO_REFRESH_LOCK,
  type RefreshLock,
} from "./refresh-lock.ts";
import type {
  OrganizationChangedCallback,
  SessionClearedCallback,
} from "./session-scope.ts";
import {
  endsCredential,
  type SessionGrant,
  type SessionStrategy,
  type SessionStrategyResult,
} from "./session-strategy.ts";

/** Floor for the proactive-refresh delay, so a margin larger than the token lifetime cannot loop. */
export const MIN_REFRESH_DELAY_MS = 1_000;
/** `setTimeout` stores its delay in 32 bits; a longer delay fires immediately. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export interface DefaultAuthAdapterDeps {
  readonly strategy: SessionStrategy;
  readonly config: AuthConfig;
  readonly contextSource: AuthContextSource;
  /** Defaults to `NO_REFRESH_LOCK`. Web provides `createWebRefreshLock()`. */
  readonly refreshLock?: RefreshLock;
  /** Needed only when the strategy suspends renewal in the background. */
  readonly lifecycle?: LifecyclePort;
  readonly onSessionCleared?: SessionClearedCallback;
  /** Runs before the context of a newly selected organization is fetched. */
  readonly onOrganizationChanged?: OrganizationChangedCallback;
  /** Milliseconds since the epoch. Defaults to `Date.now`. */
  readonly now?: () => number;
}

const OK: AuthOperationResult = { ok: true };
const failed = (code: string): AuthOperationResult => ({ ok: false, code });

export class DefaultAuthAdapter implements AuthAdapter {
  private readonly strategy: SessionStrategy;
  private readonly config: AuthConfig;
  private readonly contextSource: AuthContextSource;
  private readonly lock: RefreshLock;
  private readonly onSessionCleared: SessionClearedCallback | undefined;
  private readonly onOrganizationChanged:
    OrganizationChangedCallback | undefined;
  private readonly now: () => number;

  private readonly state$ = new BehaviorSubject<AuthState>("initializing");
  private readonly context$ = new BehaviorSubject<RequestContext | null>(null);
  private readonly active$ = new BehaviorSubject<Membership | null>(null);
  private readonly events$ = new Subject<SessionEvent>();

  private accessToken: string | null = null;
  private expiresAtMs = 0;
  private inFlight: Promise<AuthOperationResult> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private suspended = false;
  /** Bumped whenever a session ends, so a late result for an ended session is discarded. */
  private generation = 0;
  private contextRevision = 0;
  private switchesInFlight = 0;
  private unsubscribeLifecycle: (() => void) | undefined;

  readonly authState: Observable<AuthState> = this.state$.asObservable();
  readonly context: Observable<RequestContext | null> =
    this.context$.asObservable();
  readonly activeOrganization: Observable<Membership | null> =
    this.active$.asObservable();
  readonly sessionEvents: Observable<SessionEvent> =
    this.events$.asObservable();

  constructor(deps: DefaultAuthAdapterDeps) {
    assertValidAuthConfig(deps.config);
    this.strategy = deps.strategy;
    this.config = deps.config;
    this.contextSource = deps.contextSource;
    this.lock = deps.refreshLock ?? NO_REFRESH_LOCK;
    this.onSessionCleared = deps.onSessionCleared;
    this.onOrganizationChanged = deps.onOrganizationChanged;
    this.now = deps.now ?? Date.now;
    if (
      deps.lifecycle !== undefined &&
      this.strategy.suspendsRenewalInBackground
    ) {
      this.unsubscribeLifecycle = deps.lifecycle.onEvent((event) =>
        this.onLifecycle(event),
      );
    }
  }

  /** Current state, for synchronous reads. */
  get currentState(): AuthState {
    return this.state$.value;
  }

  async login(credentials: LoginCredentials): Promise<AuthOperationResult> {
    const result = await this.strategy.signIn(credentials);
    if (!result.ok) return failed(result.code);
    return this.establish(result.grant);
  }

  async logout(): Promise<void> {
    try {
      await this.strategy.signOut();
    } catch {
      // Sign-out never fails the caller: local state is cleared regardless (Requirement 16.9).
    }
    await this.endSession("signedOut");
  }

  async restoreSession(): Promise<AuthOperationResult> {
    const result = await this.strategy.restore();
    if (result.ok) return this.establish(result.grant, "restore");
    if (endsCredential(result.code)) {
      await this.endSession("noSession");
    } else {
      this.suspendSession("refreshFailed");
    }
    return failed(result.code);
  }

  refresh(): Promise<AuthOperationResult> {
    if (this.inFlight !== null) return this.inFlight;
    if (this.accessToken === null) return Promise.resolve(failed("NO_SESSION"));
    this.clearTimer();
    const flight = this.runRefresh().finally(() => {
      this.inFlight = null;
    });
    this.inFlight = flight;
    return flight;
  }

  async getAccessToken(): Promise<string | null> {
    // A caller that arrives mid-refresh gets the new token, not the one about to be replaced.
    if (this.inFlight !== null) await this.inFlight;
    return this.accessToken;
  }

  async reloadContext(): Promise<AuthOperationResult> {
    if (this.switchesInFlight > 0) return failed("CONTEXT_CHANGED");
    const revision = ++this.contextRevision;
    const generation = this.generation;
    const previous = this.context$.value;
    const token = await this.getAccessToken();
    if (previous === null || token === null || generation !== this.generation)
      return failed("NO_SESSION");
    const result = await this.contextSource.load(token);
    if (generation !== this.generation) return failed("NO_SESSION");
    if (revision !== this.contextRevision) return failed("CONTEXT_CHANGED");
    if (this.context$.value !== previous) return failed("CONTEXT_CHANGED");
    if (!result.ok) return failed(result.code);
    if (result.context.userId !== previous.userId)
      return failed("INVALID_RESPONSE");
    const before = previous.memberships.find(
      (m) => m.organizationId === previous.activeOrganizationId,
    );
    const after = result.context.memberships.find(
      (m) => m.organizationId === result.context.activeOrganizationId,
    );
    if (
      before?.organizationId !== after?.organizationId ||
      before?.role !== after?.role ||
      before?.organizationStatus !== after?.organizationStatus ||
      previous.platformRoles?.includes("PLATFORM_ADMIN") !==
        result.context.platformRoles?.includes("PLATFORM_ADMIN")
    ) {
      await this.onOrganizationChanged?.();
    }
    if (generation !== this.generation) return failed("NO_SESSION");
    if (revision !== this.contextRevision) return failed("CONTEXT_CHANGED");
    if (this.context$.value !== previous) return failed("CONTEXT_CHANGED");
    this.applyContext(result.context);
    return OK;
  }

  async switchOrganization(
    organizationId: string,
  ): Promise<AuthOperationResult> {
    const context = this.context$.value;
    const token = this.accessToken;
    if (context === null || token === null) return failed("NO_SESSION");
    // Fail closed before any call for an organization the context does not contain.
    if (!context.memberships.some((m) => m.organizationId === organizationId)) {
      return failed("FORBIDDEN");
    }
    const generation = this.generation;
    const revision = ++this.contextRevision;
    this.switchesInFlight++;
    try {
      // Drop the previous organization's Session_Scoped_State before the new context is fetched.
      if (organizationId !== context.activeOrganizationId) {
        try {
          await this.onOrganizationChanged?.();
        } catch {
          // A faulty subscriber must not block the switch.
        }
        if (generation !== this.generation) return failed("NO_SESSION");
        if (revision !== this.contextRevision) return failed("CONTEXT_CHANGED");
      }
      const result = await this.contextSource.switchOrganization(
        token,
        organizationId,
      );
      if (generation !== this.generation) return failed("NO_SESSION");
      if (revision !== this.contextRevision) return failed("CONTEXT_CHANGED");
      if (!result.ok) return failed(result.code);
      this.applyContext(result.context);
      this.events$.next({ type: "organizationSwitched", organizationId });
      return OK;
    } finally {
      this.switchesInFlight--;
    }
  }

  /**
   * The Gateway answered an authenticated request with `401 UNAUTHENTICATED` (Requirement 17.3):
   * the session is over. Ends it as in Requirement 16.7 (credentials and Session_Scoped_State
   * cleared, `ON_SESSION_CLEARED`, `sessionEnded` with reason `unauthenticatedResponse`, state
   * `unauthenticated`) without calling `/auth/logout`, because the Gateway has just said there is
   * no session. Does nothing when the session has already ended, so concurrent 401s end it once.
   */
  async handleUnauthenticated(): Promise<void> {
    if (this.state$.value === "unauthenticated") return;
    await this.endSession("unauthenticatedResponse");
  }

  /** Stops the timer and the lifecycle subscription. Call when the adapter is destroyed. */
  dispose(): void {
    this.clearTimer();
    this.unsubscribeLifecycle?.();
    this.unsubscribeLifecycle = undefined;
  }

  // ------------------------------------------------------------------ establishing a session

  private async establish(
    grant: SessionGrant,
    origin: "login" | "restore" = "login",
  ): Promise<AuthOperationResult> {
    this.applyGrant(grant);
    const generation = this.generation;
    const loaded: AuthContextResult = await this.contextSource.load(
      grant.accessToken,
    );
    if (generation !== this.generation) return failed("NO_SESSION");
    if (
      !loaded.ok &&
      origin === "restore" &&
      isTransientContextFailure(loaded.code)
    ) {
      // No answer is not a rejection: keep the refresh credential, as for a transient renewal
      // failure, so the user can retry without signing in again.
      this.suspendSession("refreshFailed");
      return failed(loaded.code);
    }
    if (!loaded.ok) {
      // The sign-in worked but the context did not load: do not leave a half-open session.
      try {
        await this.strategy.signOut();
      } catch {
        // Nothing more to do; local state is cleared below.
      }
      await this.endSession("noSession");
      return failed(loaded.code);
    }
    this.applyContext(loaded.context);
    this.transition("authenticated");
    this.schedule();
    return OK;
  }

  private applyGrant(grant: SessionGrant): void {
    this.accessToken = grant.accessToken;
    this.expiresAtMs = Date.parse(grant.expiresAt);
  }

  private applyContext(context: RequestContext): void {
    this.context$.next(context);
    this.active$.next(
      context.memberships.find(
        (m) => m.organizationId === context.activeOrganizationId,
      ) ?? null,
    );
  }

  // ------------------------------------------------------------------------- refresh

  private async runRefresh(): Promise<AuthOperationResult> {
    const generation = this.generation;
    this.transition("refreshing");
    let result: SessionStrategyResult;
    try {
      result = await this.lock.run(AUTH_REFRESH_LOCK_NAME, () =>
        this.strategy.renew(),
      );
    } catch {
      result = { ok: false, code: "UNEXPECTED" };
    }
    // The session ended (logout, another failure) while the renewal was in flight.
    if (generation !== this.generation) return failed("NO_SESSION");

    if (result.ok) {
      this.applyGrant(result.grant);
      this.transition("authenticated");
      this.schedule();
      return OK;
    }
    if (endsCredential(result.code)) {
      await this.endSession("refreshFailed");
      return failed(result.code);
    }
    // Transient failure: the credential is still usable.
    if (this.expiresAtMs > this.now()) {
      this.transition("authenticated");
      this.scheduleAfter(this.config.refreshRetryDelaySeconds * 1_000);
    } else {
      this.suspendSession("refreshFailed");
    }
    return failed(result.code);
  }

  // -------------------------------------------------------------------------- timer

  private schedule(): void {
    const untilMargin =
      this.expiresAtMs -
      this.now() -
      this.config.refreshSafetyMarginSeconds * 1_000;
    this.scheduleAfter(untilMargin);
  }

  private scheduleAfter(delayMs: number): void {
    this.clearTimer();
    if (this.accessToken === null || this.isSuspendedInBackground()) return;
    const delay = Math.min(
      Math.max(delayMs, MIN_REFRESH_DELAY_MS),
      MAX_TIMER_DELAY_MS,
    );
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh();
    }, delay);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private isSuspendedInBackground(): boolean {
    return this.strategy.suspendsRenewalInBackground && this.suspended;
  }

  private onLifecycle(event: LifecycleEvent): void {
    if (event === "background" || event === "pause") {
      this.suspended = true;
      this.clearTimer();
      return;
    }
    if (!this.suspended) return;
    this.suspended = false;
    if (this.accessToken === null || this.inFlight !== null) return;
    const untilMargin =
      this.expiresAtMs -
      this.now() -
      this.config.refreshSafetyMarginSeconds * 1_000;
    if (untilMargin <= 0) {
      void this.refresh();
    } else {
      this.schedule();
    }
  }

  // ------------------------------------------------------------------ ending a session

  /**
   * Clears credentials and Session_Scoped_State, then announces it (Requirement 16.7). The order is
   * fixed: nothing is announced until everything is cleared.
   */
  private async endSession(reason: AuthTransitionReason): Promise<void> {
    this.generation += 1;
    // Drop the shared flight first: the hook below may call `getAccessToken()`, which must not wait
    // on the very refresh that is ending the session.
    this.inFlight = null;
    this.clearTimer();
    this.accessToken = null;
    this.expiresAtMs = 0;
    this.context$.next(null);
    this.active$.next(null);
    try {
      await this.strategy.clearCredentials();
    } catch {
      // Clearing never blocks the transition.
    }
    try {
      await this.onSessionCleared?.(reason);
    } catch {
      // A faulty subscriber must not keep a session alive.
    }
    this.transition("unauthenticated", reason);
    this.events$.next({ type: "sessionEnded", reason });
  }

  /**
   * The access token is gone but the refresh credential is kept: the user can sign in again
   * without losing the route (`reauthRequired`). The context is kept for the same reason.
   */
  private suspendSession(reason: AuthTransitionReason): void {
    this.generation += 1;
    this.clearTimer();
    this.accessToken = null;
    this.expiresAtMs = 0;
    this.transition("reauthRequired", reason);
  }

  private transition(state: AuthState, reason?: AuthTransitionReason): void {
    const from = this.state$.value;
    if (!canTransition(from, state)) return;
    if (transitionRequiresReason(state) && reason === undefined) {
      throw new Error(`A transition to "${state}" requires a reason.`);
    }
    this.state$.next(state);
    this.events$.next(
      reason === undefined
        ? { type: "stateChanged", state }
        : { type: "stateChanged", state, reason },
    );
  }
}
