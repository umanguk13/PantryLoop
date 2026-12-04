/**
 * Fake `AuthAdapter` (Requirement 30.2). In-memory, deterministic, no network.
 * Lives in the `testing` secondary entry point of `core/auth` so shared/testing does not depend on
 * core/auth. Never re-exported from the library `index.ts`.
 */
import { BehaviorSubject, Subject, type Observable } from "rxjs";
import type {
  AuthAdapter,
  AuthOperationResult,
  AuthTransitionReason,
  LoginCredentials,
  SessionEvent,
} from "../auth-adapter.ts";
import type {
  AuthState,
  Membership,
  RequestContext,
} from "@pantryloop/frontend/shared/models";

export interface FakeAuthAccount {
  readonly credentials: LoginCredentials;
  readonly context: RequestContext;
}

export interface FakeAuthAdapterOptions {
  /** Accounts that `login` accepts. Any other credentials fail with `INVALID_CREDENTIALS`. */
  readonly accounts?: readonly FakeAuthAccount[];
  /** When set, `restoreSession` succeeds into this context, as after a page reload. */
  readonly restorable?: RequestContext;
}

export type FakeAuthCall =
  | "login"
  | "logout"
  | "restoreSession"
  | "refresh"
  | "reloadContext"
  | "getAccessToken"
  | "switchOrganization";

const FAILED = (code: string): AuthOperationResult => ({ ok: false, code });
const OK: AuthOperationResult = { ok: true };

export class FakeAuthAdapter implements AuthAdapter {
  /** Operations in call order, for assertions. */
  readonly calls: FakeAuthCall[] = [];
  /** Make the next `refresh` fail once (then clears itself). */
  failNextRefresh = false;

  private readonly state$ = new BehaviorSubject<AuthState>("initializing");
  private readonly context$ = new BehaviorSubject<RequestContext | null>(null);
  private readonly active$ = new BehaviorSubject<Membership | null>(null);
  private readonly events$ = new Subject<SessionEvent>();
  private tokenCounter = 0;
  private token: string | null = null;

  constructor(private readonly options: FakeAuthAdapterOptions = {}) {}

  readonly authState: Observable<AuthState> = this.state$.asObservable();
  readonly context: Observable<RequestContext | null> =
    this.context$.asObservable();
  readonly activeOrganization: Observable<Membership | null> =
    this.active$.asObservable();
  readonly sessionEvents: Observable<SessionEvent> =
    this.events$.asObservable();

  /** Synchronous reads for assertions. */
  get currentState(): AuthState {
    return this.state$.value;
  }
  get currentContext(): RequestContext | null {
    return this.context$.value;
  }
  get currentActiveOrganization(): Membership | null {
    return this.active$.value;
  }

  login(credentials: LoginCredentials): Promise<AuthOperationResult> {
    this.calls.push("login");
    const account = this.options.accounts?.find(
      (a) =>
        a.credentials.email === credentials.email &&
        a.credentials.password === credentials.password,
    );
    if (!account) return Promise.resolve(FAILED("INVALID_CREDENTIALS"));
    this.establish(account.context);
    return Promise.resolve(OK);
  }

  logout(): Promise<void> {
    this.calls.push("logout");
    this.clear("signedOut");
    return Promise.resolve();
  }

  restoreSession(): Promise<AuthOperationResult> {
    this.calls.push("restoreSession");
    if (!this.options.restorable) {
      this.clear("noSession");
      return Promise.resolve(FAILED("NO_SESSION"));
    }
    this.establish(this.options.restorable);
    return Promise.resolve(OK);
  }

  refresh(): Promise<AuthOperationResult> {
    this.calls.push("refresh");
    if (this.state$.value !== "authenticated")
      return Promise.resolve(FAILED("NO_SESSION"));
    if (this.failNextRefresh) {
      this.failNextRefresh = false;
      this.transition("reauthRequired", "refreshFailed");
      this.token = null;
      return Promise.resolve(FAILED("REFRESH_FAILED"));
    }
    this.transition("refreshing");
    this.token = this.nextToken();
    this.transition("authenticated");
    return Promise.resolve(OK);
  }

  reloadContext(): Promise<AuthOperationResult> {
    this.calls.push("reloadContext");
    return Promise.resolve(
      this.context$.value === null ? FAILED("NO_SESSION") : OK,
    );
  }

  getAccessToken(): Promise<string | null> {
    this.calls.push("getAccessToken");
    return Promise.resolve(this.token);
  }

  switchOrganization(organizationId: string): Promise<AuthOperationResult> {
    this.calls.push("switchOrganization");
    const context = this.context$.value;
    const membership = context?.memberships.find(
      (m) => m.organizationId === organizationId,
    );
    if (!context || !membership) return Promise.resolve(FAILED("FORBIDDEN"));
    this.context$.next({ ...context, activeOrganizationId: organizationId });
    this.active$.next(membership);
    this.events$.next({ type: "organizationSwitched", organizationId });
    return Promise.resolve(OK);
  }

  /** Test control: end the session as if the server rejected the token. */
  expireSession(): void {
    this.token = null;
    this.context$.next(null);
    this.active$.next(null);
    this.transition("reauthRequired", "sessionExpired");
  }

  private establish(context: RequestContext): void {
    this.token = this.nextToken();
    this.context$.next(context);
    const activeId = context.activeOrganizationId;
    this.active$.next(
      context.memberships.find((m) => m.organizationId === activeId) ?? null,
    );
    this.transition("authenticated");
  }

  private clear(reason: AuthTransitionReason): void {
    this.token = null;
    this.context$.next(null);
    this.active$.next(null);
    this.transition("unauthenticated", reason);
  }

  private transition(state: AuthState, reason?: AuthTransitionReason): void {
    this.state$.next(state);
    this.events$.next(
      reason === undefined
        ? { type: "stateChanged", state }
        : { type: "stateChanged", state, reason },
    );
  }

  private nextToken(): string {
    this.tokenCounter += 1;
    return `fake-access-token-${this.tokenCounter}`;
  }
}

export function createFakeAuthAdapter(
  options?: FakeAuthAdapterOptions,
): FakeAuthAdapter {
  return new FakeAuthAdapter(options);
}
