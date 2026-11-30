import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { TranslocoService } from "@jsverse/transloco";
import { ForbiddenStateComponent } from "@pantryloop/frontend/shared/ui";
import { catchError, map, of } from "rxjs";

/**
 * Target of `AUTH_ROUTES.forbidden` (Requirement 17.2). Shows the shared forbidden state, whose
 * text does not say whether a resource exists. The page reads neither the URL nor the session.
 *
 * The state component translates synchronously, so the page renders it once the `ui` catalog is
 * loaded. A failed download still renders it, with the keys as text.
 */
@Component({
  selector: "pl-forbidden-page",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ForbiddenStateComponent],
  template: `@if (ready()) {
    <pl-forbidden-state />
  }`,
})
export class ForbiddenPageComponent {
  private readonly transloco = inject(TranslocoService);
  protected readonly ready = toSignal(
    this.transloco
      .selectTranslate("state.forbidden.title", {}, { scope: "ui" })
      .pipe(
        map(() => true),
        catchError(() => of(true)),
      ),
    { initialValue: false },
  );
}
