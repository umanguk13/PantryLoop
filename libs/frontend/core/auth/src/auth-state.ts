/**
 * Allowed `AuthState` transitions and event validity (Requirements 15.2, 16.7).
 * Pure functions, no Angular import.
 */
import type { AuthState } from "@pantryloop/frontend/shared/models";
import type { SessionEvent } from "./auth-adapter.ts";
import { AUTH_TRANSITION_REASONS } from "./auth-adapter.ts";

/**
 * Every state an `AuthAdapter` may move to from a given state. A state does not transition to
 * itself. `refreshing` may end in `unauthenticated` (refresh rejected, Requirement 16.7) or
 * `reauthRequired` (the user can sign in again without losing the route).
 */
export const AUTH_STATE_TRANSITIONS: Readonly<
  Record<AuthState, readonly AuthState[]>
> = {
  initializing: ["authenticated", "unauthenticated", "reauthRequired"],
  unauthenticated: ["authenticated"],
  authenticated: ["refreshing", "unauthenticated", "reauthRequired"],
  refreshing: ["authenticated", "unauthenticated", "reauthRequired"],
  reauthRequired: ["authenticated", "unauthenticated"],
};

export function canTransition(from: AuthState, to: AuthState): boolean {
  return AUTH_STATE_TRANSITIONS[from].includes(to);
}

/** Transitions to these states must carry an `AuthTransitionReason` (Requirement 15.2). */
export function transitionRequiresReason(to: AuthState): boolean {
  return to === "unauthenticated" || to === "reauthRequired";
}

/** True when a `stateChanged` event carries a reason exactly where one is required. */
export function isValidSessionEvent(event: SessionEvent): boolean {
  if (event.type !== "stateChanged") return true;
  if (transitionRequiresReason(event.state)) {
    return (
      event.reason !== undefined &&
      (AUTH_TRANSITION_REASONS as readonly string[]).includes(event.reason)
    );
  }
  return event.reason === undefined;
}
