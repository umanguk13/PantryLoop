/**
 * Cross-tab refresh lock (Requirements 16.6, 16.8; ADR-0008 decision 6).
 *
 * The web refresh cookie is single-use. Two tabs that refresh at the same moment would present
 * the same cookie, and the second request would look like token reuse and end the session. The
 * adapter therefore runs every renewal inside a `RefreshLock`. On web the lock is the Web Locks
 * API, which is shared by every tab of the origin. Where the API is missing the lock degrades to
 * running the task directly: renewals are still single-flight inside one tab, but two tabs can race.
 * Capacitor and Electron have one JavaScript context and use `NO_REFRESH_LOCK`.
 */
import { InjectionToken } from "@angular/core";

export interface RefreshLock {
  /** Runs `task` while holding the named lock. Resolves or rejects with the task's outcome. */
  run<T>(name: string, task: () => Promise<T>): Promise<T>;
}

export const AUTH_REFRESH_LOCK = new InjectionToken<RefreshLock>(
  "AUTH_REFRESH_LOCK",
);

/** Name of the lock the adapter takes around a renewal. */
export const AUTH_REFRESH_LOCK_NAME = "pantryloop-auth-refresh";

/** The part of `LockManager` this file uses, so tests can supply a double. */
export interface LockManagerLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

/** Runs the task without a lock. For platforms with a single JavaScript context. */
export const NO_REFRESH_LOCK: RefreshLock = {
  run: (_name, task) => task(),
};

export interface WebRefreshLockOptions {
  /**
   * The lock manager to use. Omit to use `navigator.locks` when it exists. Pass `null` to force
   * the fallback.
   */
  readonly locks?: LockManagerLike | null;
}

function browserLocks(): LockManagerLike | undefined {
  const nav = (globalThis as { navigator?: { locks?: LockManagerLike } })
    .navigator;
  const locks = nav?.locks;
  return locks !== undefined && typeof locks.request === "function"
    ? locks
    : undefined;
}

export function createWebRefreshLock(
  options: WebRefreshLockOptions = {},
): RefreshLock {
  return {
    async run<T>(name: string, task: () => Promise<T>): Promise<T> {
      const locks =
        options.locks === undefined
          ? browserLocks()
          : (options.locks ?? undefined);
      if (locks === undefined) return task();
      let started = false;
      try {
        return await locks.request(name, () => {
          started = true;
          return task();
        });
      } catch (error) {
        // A failure of the task itself is the task's outcome. A failure to obtain the lock falls
        // back to running unlocked, which is what the missing-API case does.
        if (started) throw error;
        return task();
      }
    },
  };
}
