/**
 * Session_Scoped_State registry (Requirements 12.3, 12.4, 16.7).
 *
 * Services that hold state tied to the signed-in user or the active organization register a clear
 * function here. `clearAll` runs on sign-out, on session end and on active-organization change.
 * The registry holds only function references and names. It persists nothing (Requirement 12.4),
 * and clear errors are reported by registration name only, never by message.
 */
import {
  DestroyRef,
  Injectable,
  InjectionToken,
  inject,
  signal,
  type WritableSignal,
} from "@angular/core";
import type { AuthTransitionReason } from "./auth-adapter.ts";

/** Why Session_Scoped_State is being cleared. */
export type SessionClearReason =
  "signOut" | "organizationChanged" | "sessionEnded";

/** Names of registrations whose clear function threw or rejected. Never carries error details. */
export interface SessionClearReport {
  readonly reason: SessionClearReason;
  readonly failed: readonly string[];
}

export type SessionClearFn = () => void | Promise<void>;

export type SessionClearedCallback = (
  reason: AuthTransitionReason,
) => void | Promise<void>;

/** Called by the adapter before it fetches the context of a newly selected organization. */
export type OrganizationChangedCallback = () => void | Promise<void>;

/** Maps an auth transition reason to a clear reason. Only an explicit sign-out is `signOut`. */
export function toSessionClearReason(
  reason: AuthTransitionReason,
): SessionClearReason {
  return reason === "signedOut" ? "signOut" : "sessionEnded";
}

// @no-session-data: the registry itself holds only clear functions and names
@Injectable({ providedIn: "root" })
export class SessionScope {
  private readonly entries = new Map<
    symbol,
    { readonly name: string; readonly clear: SessionClearFn }
  >();

  /** Registers a clear function. The returned function unregisters it and is safe to call twice. */
  register(name: string, clearFn: SessionClearFn): () => void {
    const key = Symbol(name);
    this.entries.set(key, { name, clear: clearFn });
    return () => {
      this.entries.delete(key);
    };
  }

  /**
   * Runs every registered clear function. One failing function does not stop the others. Never
   * rejects. Registrations made while clearing are not run in this pass.
   */
  async clearAll(reason: SessionClearReason): Promise<SessionClearReport> {
    const snapshot = [...this.entries.values()];
    const failed: string[] = [];
    await Promise.all(
      snapshot.map(async (entry) => {
        try {
          await entry.clear();
        } catch {
          failed.push(entry.name);
        }
      }),
    );
    return { reason, failed };
  }

  /** Registration names, in registration order. For tests and diagnostics. */
  registeredNames(): readonly string[] {
    return [...this.entries.values()].map((entry) => entry.name);
  }
}

/** Test utility: the introspection surface of `SessionScope`. */
export type SessionScopeIntrospection = Pick<SessionScope, "registeredNames">;

/** Default hook: clears the registry when the session ends. */
export const ON_SESSION_CLEARED = new InjectionToken<SessionClearedCallback>(
  "ON_SESSION_CLEARED",
  {
    providedIn: "root",
    factory: () => {
      const scope = inject(SessionScope);
      return async (reason) => {
        await scope.clearAll(toSessionClearReason(reason));
      };
    },
  },
);

/** Default hook: clears the registry when the active organization changes. */
export const ON_ORGANIZATION_CHANGED =
  new InjectionToken<OrganizationChangedCallback>("ON_ORGANIZATION_CHANGED", {
    providedIn: "root",
    factory: () => {
      const scope = inject(SessionScope);
      return async () => {
        await scope.clearAll("organizationChanged");
      };
    },
  });

export interface SessionScopedOptions {
  readonly scope?: SessionScope;
  readonly destroyRef?: DestroyRef;
}

/**
 * Registers `clearFn` and unregisters it when the owner is destroyed. Call in an injection
 * context, or pass `scope` and `destroyRef`.
 */
export function registerSessionScoped(
  name: string,
  clearFn: SessionClearFn,
  options: SessionScopedOptions = {},
): () => void {
  const scope = options.scope ?? inject(SessionScope);
  const destroyRef = options.destroyRef ?? inject(DestroyRef);
  const unregister = scope.register(name, clearFn);
  destroyRef.onDestroy(unregister);
  return unregister;
}

let anonymousSignals = 0;

/** A signal that resets to `initial` whenever Session_Scoped_State is cleared. Never persisted. */
export function sessionScopedSignal<T>(
  initial: T,
  name?: string,
  options: SessionScopedOptions = {},
): WritableSignal<T> {
  const state = signal(initial);
  anonymousSignals += 1;
  registerSessionScoped(
    name ?? `sessionScopedSignal#${anonymousSignals}`,
    () => state.set(initial),
    options,
  );
  return state;
}
