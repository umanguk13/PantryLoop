/**
 * `AuthAdapter` port (Requirements 15.1, 15.2, 15.5, 16.7).
 *
 * UI code depends on this port, never on how a platform stores or renews a session. The shape is
 * identical on web, Capacitor and Electron. Platform differences live in `SessionStrategy`
 * (`session-strategy.ts`). Implementations call only the Gateway auth endpoints
 * (`/api/v1/auth/session`, `/api/v1/auth/refresh`, `/api/v1/auth/logout`, `/api/v1/me`,
 * `/api/v1/me/active-organization`) and never decode a token for an authorization decision.
 */
import { InjectionToken } from "@angular/core";
import type { Observable } from "rxjs";
import type {
  AuthState,
  Membership,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import type { SessionSecurityLevel } from "./session-strategy.ts";

// TEMPORARY(contract: POST /api/v1/auth/session request body (not in apps/api-gateway/openapi.yaml; integration contract section 8), reconcile: task 46)
/** Credentials passed to `login`. Never logged, never stored by the adapter. */
export interface LoginCredentials {
  readonly email: string;
  readonly password: string;
}

/** Why the state moved to `unauthenticated` or `reauthRequired` (Requirement 15.2). */
export const AUTH_TRANSITION_REASONS = [
  "signedOut",
  "sessionExpired",
  "refreshFailed",
  "unauthenticatedResponse",
  "noSession",
] as const;
export type AuthTransitionReason = (typeof AUTH_TRANSITION_REASONS)[number];

/** Outcome of an adapter operation. `code` is a stable code, never a server message. */
export type AuthOperationResult =
  { readonly ok: true } | { readonly ok: false; readonly code: string };

/**
 * Events on `AuthAdapter.sessionEvents`. No variant carries a token, credential, address or
 * contact detail (Requirement 16.1).
 */
export type SessionEvent =
  | {
      readonly type: "stateChanged";
      readonly state: AuthState;
      /** Present for every transition to `unauthenticated` or `reauthRequired`. */
      readonly reason?: AuthTransitionReason;
    }
  | { readonly type: "organizationSwitched"; readonly organizationId: string }
  /**
   * Emitted after credentials and Session_Scoped_State are cleared (Requirement 16.7), so
   * subscribers can drop their own session-scoped state.
   */
  | { readonly type: "sessionEnded"; readonly reason: AuthTransitionReason }
  /** The platform cannot protect the refresh credential and the session is memory-only. */
  | {
      readonly type: "securityDegraded";
      readonly securityLevel: SessionSecurityLevel;
    };

export interface AuthAdapter {
  /** `POST /api/v1/auth/session`, then loads `/api/v1/me`. */
  login(credentials: LoginCredentials): Promise<AuthOperationResult>;
  /**
   * `POST /api/v1/auth/logout`. Clears every credential and Session_Scoped_State even when the
   * call fails (Requirement 16.9). Never rejects.
   */
  logout(): Promise<void>;
  /** Restores a session after relaunch or reload without user input. */
  restoreSession(): Promise<AuthOperationResult>;
  /**
   * Renews the access token. Concurrent callers share one refresh (Requirement 16.6). A failed
   * or already-used refresh ends the session (Requirement 16.7).
   */
  refresh(): Promise<AuthOperationResult>;
  /** The access token, or `null` when there is no session. Never persisted by callers. */
  getAccessToken(): Promise<string | null>;
  /** `PUT /api/v1/me/active-organization`. Fails closed for an organization not in the context. */
  switchOrganization(organizationId: string): Promise<AuthOperationResult>;

  /** Replays the current state to new subscribers. Transitions follow `AUTH_STATE_TRANSITIONS`. */
  readonly authState: Observable<AuthState>;
  /** The current `/me` context, or `null` without a session. */
  readonly context: Observable<RequestContext | null>;
  readonly activeOrganization: Observable<Membership | null>;
  readonly sessionEvents: Observable<SessionEvent>;
}

export const AUTH_ADAPTER = new InjectionToken<AuthAdapter>("AUTH_ADAPTER");
