import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { Router } from "@angular/router";
import { TranslocoService } from "@jsverse/transloco";
import { AUTH_ADAPTER, AUTH_ROUTES } from "@pantryloop/frontend/core/auth";
import { catchError, map, of } from "rxjs";

/**
 * Sign-out action (Requirement 16.9). It is shown only while a session context exists.
 *
 * The adapter calls `/api/v1/auth/logout` and clears every credential and Session_Scoped_State
 * even when that call fails, and never rejects. This component then navigates to the login route
 * unconditionally, so a failed logout call still ends on the sign-in page. The navigation uses a
 * bare URL tree: no query, fragment or state (Requirement 6.8), and no return route is kept,
 * because the user left on purpose.
 *
 * i18n-used: shell.signOut
 */
@Component({
  selector: "pl-sign-out-button",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (signedIn()) {
      <button
        type="button"
        class="pl-sign-out"
        [disabled]="busy()"
        (click)="signOut()"
      >
        {{ label() }}
      </button>
    }
  `,
})
export class SignOutButtonComponent {
  private readonly adapter = inject(AUTH_ADAPTER);
  private readonly router = inject(Router);
  private readonly routes = inject(AUTH_ROUTES);
  private readonly transloco = inject(TranslocoService);

  protected readonly busy = signal(false);
  protected readonly signedIn = toSignal(
    this.adapter.context.pipe(map((context) => context !== null)),
    { initialValue: false },
  );
  protected readonly label = toSignal(
    this.transloco
      .selectTranslate("signOut", {}, { scope: "shell" })
      .pipe(catchError(() => of("shell.signOut"))),
    { initialValue: "" },
  );

  protected async signOut(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.adapter.logout();
    } catch {
      // Contract: logout never rejects. A defect must still not keep the user signed in view.
    } finally {
      this.busy.set(false);
      await this.router.navigateByUrl(
        this.router.createUrlTree([this.routes.login]),
      );
    }
  }
}
