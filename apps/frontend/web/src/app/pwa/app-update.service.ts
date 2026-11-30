import { DOCUMENT } from "@angular/common";
import {
  DestroyRef,
  Injectable,
  InjectionToken,
  inject,
  signal,
} from "@angular/core";
import { NavigationEnd, Router } from "@angular/router";
import { SwUpdate } from "@angular/service-worker";
import { AUTH_ADAPTER } from "@pantryloop/frontend/core/auth";
import { filter, take } from "rxjs";

/**
 * How often a running page asks for a new version (Requirement 22.5).
 *
 * PROPOSAL, not a Product Owner decision: six hours. The value is configuration kept in this one
 * place, and `APP_UPDATE_CHECK_INTERVAL_MS` lets a deployment or a test override it.
 */
export const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export const APP_UPDATE_CHECK_INTERVAL_MS = new InjectionToken<number>(
  "APP_UPDATE_CHECK_INTERVAL_MS",
  { providedIn: "root", factory: () => DEFAULT_UPDATE_CHECK_INTERVAL_MS },
);

/** Reloads the page. A token so tests do not navigate the test document. */
export const PAGE_RELOADER = new InjectionToken<() => void>("PAGE_RELOADER", {
  providedIn: "root",
  factory: () => {
    const document = inject(DOCUMENT);
    return () => {
      document.location.reload();
    };
  },
});

/**
 * True when a form control on the page holds input the user has not saved. Angular marks edited
 * controls and their forms with the `ng-dirty` class, so no form needs to register itself.
 */
export function hasUnsavedInput(document: Document): boolean {
  return document.querySelector(".ng-dirty") !== null;
}

/**
 * Service_Worker update lifecycle for the web production build (Requirements 22.3 to 22.5).
 *
 * - A new version is checked for when the page returns to the foreground and on an interval.
 * - A ready version is downloaded already; it is applied only when the user asks, or after
 *   sign-out. It is never applied while a form has unsaved input.
 * - An unrecoverable worker state asks the user to reload.
 *
 * Without an enabled worker (development, native builds) the service does nothing. It reads no
 * request or response and stores nothing, so it adds nothing to the Cache_Exclusion_List scope.
 */
// @no-session-data: holds only update-lifecycle flags, no user or organization data
@Injectable({ providedIn: "root" })
export class AppUpdateService {
  private readonly swUpdate = inject(SwUpdate);
  private readonly document = inject(DOCUMENT);
  private readonly reloader = inject(PAGE_RELOADER);
  private readonly router = inject(Router);
  private readonly adapter = inject(AUTH_ADAPTER);
  private readonly destroyRef = inject(DestroyRef);
  private readonly intervalMs = inject(APP_UPDATE_CHECK_INTERVAL_MS);

  private readonly readySignal = signal(false);
  private readonly unrecoverableSignal = signal(false);
  private readonly blockedSignal = signal(false);

  /** A new version is installed and waits for the user. */
  readonly updateReady = this.readySignal.asReadonly();
  /** The worker cannot recover; the user is asked to reload. */
  readonly unrecoverable = this.unrecoverableSignal.asReadonly();
  /** The user asked to apply the update while a form had unsaved input. */
  readonly blockedByUnsavedInput = this.blockedSignal.asReadonly();

  private started = false;

  /** Starts listening. Safe to call more than once. */
  start(): void {
    if (this.started || !this.swUpdate.isEnabled) return;
    const intervalMs = this.intervalMs;
    this.started = true;

    const versions = this.swUpdate.versionUpdates.subscribe((event) => {
      if (event.type === "VERSION_READY") this.readySignal.set(true);
    });
    const unrecoverable = this.swUpdate.unrecoverable.subscribe(() => {
      this.unrecoverableSignal.set(true);
    });

    const onVisibility = (): void => {
      if (this.document.visibilityState === "visible") this.check();
    };
    this.document.addEventListener("visibilitychange", onVisibility);
    const timer = setInterval(() => {
      this.check();
    }, intervalMs);

    // Sign-out ends the session context. The update is then applied once the sign-in page shows,
    // so the form the user left is gone and the reload loses nothing.
    let signedIn = false;
    const context = this.adapter.context.subscribe((value) => {
      const wasSignedIn = signedIn;
      signedIn = value !== null;
      if (wasSignedIn && !signedIn && this.readySignal())
        this.applyAfterSignOut();
    });

    this.destroyRef.onDestroy(() => {
      versions.unsubscribe();
      unrecoverable.unsubscribe();
      context.unsubscribe();
      clearInterval(timer);
      this.document.removeEventListener("visibilitychange", onVisibility);
    });
  }

  /** User action on the update notice. Refused while a form has unsaved input. */
  async applyUpdate(): Promise<void> {
    if (hasUnsavedInput(this.document)) {
      this.blockedSignal.set(true);
      return;
    }
    await this.activateAndReload();
  }

  /** User action on the unrecoverable prompt. The state is broken, so it reloads directly. */
  reloadNow(): void {
    this.reloader();
  }

  private check(): void {
    // A failed check (offline, worker busy) is retried by the next trigger.
    this.swUpdate.checkForUpdate().catch(() => false);
  }

  private applyAfterSignOut(): void {
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        take(1),
      )
      .subscribe(() => {
        if (!hasUnsavedInput(this.document)) void this.activateAndReload();
      });
  }

  private async activateAndReload(): Promise<void> {
    this.blockedSignal.set(false);
    try {
      await this.swUpdate.activateUpdate();
    } catch {
      // Activation failed: reloading still loads whatever the worker serves, and the
      // unrecoverable path covers a broken worker.
    }
    this.reloader();
  }
}
